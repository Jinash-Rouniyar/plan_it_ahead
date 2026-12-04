from flask import Blueprint, request, jsonify
from flask_jwt_extended import JWTManager, create_access_token, jwt_required, get_jwt_identity
from datetime import timedelta
from sqlalchemy import Table, MetaData, select
from db_reflect import get_reflector
import bcrypt
import hmac

bp = Blueprint('auth', __name__, url_prefix='/api/auth')


def hash_password(password):
    """Hash a password with bcrypt (60 chars, fits the users.password column)."""
    # bcrypt only uses the first 72 bytes of the input
    return bcrypt.hashpw(password.encode('utf-8')[:72], bcrypt.gensalt()).decode('utf-8')


def _is_bcrypt_hash(value):
    return isinstance(value, str) and value.startswith(('$2a$', '$2b$', '$2y$')) and len(value) == 60


def verify_password(password, stored):
    """Check a password against a stored value.

    Supports bcrypt hashes and legacy plaintext values (accounts created before
    hashing was added). Returns (is_valid, needs_upgrade).
    """
    if not stored:
        return False, False
    if _is_bcrypt_hash(stored):
        try:
            return bcrypt.checkpw(password.encode('utf-8')[:72], stored.encode('utf-8')), False
        except ValueError:
            return False, False
    # Legacy plaintext password: compare in constant time and ask for an upgrade
    ok = hmac.compare_digest(password.encode('utf-8'), str(stored).encode('utf-8'))
    return ok, ok


def init_jwt(app):
    jwt = JWTManager(app)
    
    @jwt.user_identity_loader
    def user_identity_lookup(user_id):
        return str(user_id) if user_id else None
    
    @jwt.user_lookup_loader
    def user_lookup_callback(_jwt_header, jwt_payload):
        return jwt_payload.get('sub')
    
    return jwt


@bp.route('/register', methods=['POST'])
def register():
    data = request.get_json() or {}
    name = data.get('name')
    email = data.get('email')
    password = data.get('password')
    preferences = data.get('preferences')

    if not name or not email or not password:
        return jsonify({'msg': 'name, email and password required'}), 400

    ref = get_reflector()
    engine = ref['engine']
    metadata = MetaData()
    users = Table('users', metadata, autoload_with=engine)

    with engine.begin() as conn:
        existing = conn.execute(select(users).where(users.c.email == email)).first()
        if existing:
            return jsonify({'msg': 'user already exists'}), 400

        insert_values = {
            'name': name[:100] if name and len(name) > 100 else name,
            'email': email[:100] if email and len(email) > 100 else email,
            'password': hash_password(password)
        }
        if preferences:
            insert_values['preferences'] = preferences

        result = conn.execute(users.insert().values(**insert_values))
        pk_val = result.inserted_primary_key[0] if result.inserted_primary_key else None
        
        if not pk_val:
            row = conn.execute(select(users).where(users.c.email == email)).first()
            if row:
                pk_val = row._mapping['user_id']

        created = conn.execute(select(users).where(users.c.user_id == pk_val)).first()
        if not created:
            return jsonify({'msg': 'failed to create user'}), 500

        user_dict = dict(created._mapping)
        user_dict.pop('password', None)
        user_id = user_dict['user_id']
        access_token = create_access_token(
            identity=user_id,
            expires_delta=timedelta(days=7)
        )
        return jsonify({'user': user_dict, 'access_token': access_token}), 201


@bp.route('/login', methods=['POST'])
def login():
    data = request.get_json() or {}
    email = data.get('email')
    password = data.get('password')

    if not email or not password:
        return jsonify({'msg': 'email and password required'}), 400

    ref = get_reflector()
    engine = ref['engine']
    metadata = MetaData()
    users = Table('users', metadata, autoload_with=engine)

    with engine.begin() as conn:
        row = conn.execute(select(users).where(users.c.email == email)).first()
        if not row:
            return jsonify({'msg': 'invalid credentials'}), 401

        stored_password = row._mapping.get('password')
        valid, needs_upgrade = verify_password(password, stored_password)
        if not valid:
            return jsonify({'msg': 'invalid credentials'}), 401

        if needs_upgrade:
            # Transparently migrate legacy plaintext passwords to bcrypt
            conn.execute(
                users.update()
                .where(users.c.user_id == row._mapping['user_id'])
                .values(password=hash_password(password))
            )

        user_dict = dict(row._mapping)
        user_dict.pop('password', None)
        user_id = user_dict['user_id']
        access_token = create_access_token(identity=user_id)
        return jsonify({'user': user_dict, 'access_token': access_token}), 200


@bp.route('/me', methods=['GET'])
@jwt_required()
def me():
    user_id = get_jwt_identity()
    if not user_id:
        return jsonify({'msg': 'invalid token'}), 401
    
    try:
        user_id = int(user_id)
    except (ValueError, TypeError):
        return jsonify({'msg': 'invalid token'}), 401

    ref = get_reflector()
    engine = ref['engine']
    metadata = MetaData()
    users = Table('users', metadata, autoload_with=engine)

    with engine.begin() as conn:
        row = conn.execute(select(users).where(users.c.user_id == user_id)).first()
        if not row:
            return jsonify({'msg': 'user not found'}), 404
        user_dict = dict(row._mapping)
        user_dict.pop('password', None)
        return jsonify({'user': user_dict}), 200
