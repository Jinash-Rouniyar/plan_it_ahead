from flask import Blueprint, request, jsonify
from flask_jwt_extended import jwt_required, get_jwt_identity
from db_reflect import get_class, get_session
from datetime import datetime, date, timedelta
import re
from decimal import Decimal
from sqlalchemy import text, bindparam


def _get_user_id():
    user_id = get_jwt_identity()
    if not user_id:
        return None
    try:
        return int(user_id)
    except (ValueError, TypeError):
        return None

bp = Blueprint('itineraries', __name__, url_prefix='/api/itineraries')



def _nights_for(it):
    """Number of nights for an itinerary (>= 1), based on its start/end dates."""
    start = getattr(it, 'start_date', None)
    end = getattr(it, 'end_date', None)
    if start and end:
        try:
            return max(1, (end - start).days)
        except Exception:
            return 1
    return 1


def _clear_itinerary_contents(session, itinerary_id):
    """Remove the bookings, hotels and attractions linked to an itinerary.

    Flights stay in the flights table (shared reference data); only the links go.
    Uses the schema's link tables: adds, comeswith, has, booking, accommodations, includes.
    """
    booking_ids = [r[0] for r in session.execute(
        text("SELECT booking_id FROM adds WHERE itinerary_id = :i"), {'i': itinerary_id})]
    reservation_ids = []
    if booking_ids:
        reservation_ids = [r[0] for r in session.execute(
            text("SELECT reservation_id FROM has WHERE booking_id IN :b").bindparams(bindparam('b', expanding=True)),
            {'b': booking_ids})]
        for table in ('comeswith', 'has'):
            session.execute(
                text(f"DELETE FROM {table} WHERE booking_id IN :b").bindparams(bindparam('b', expanding=True)),
                {'b': booking_ids})
    session.execute(text("DELETE FROM adds WHERE itinerary_id = :i"), {'i': itinerary_id})
    if booking_ids:
        session.execute(
            text("DELETE FROM booking WHERE booking_id IN :b").bindparams(bindparam('b', expanding=True)),
            {'b': booking_ids})
    if reservation_ids:
        session.execute(
            text("DELETE FROM accommodations WHERE reservation_id IN :r").bindparams(bindparam('r', expanding=True)),
            {'r': reservation_ids})
    session.execute(text("DELETE FROM includes WHERE itinerary_id = :i"), {'i': itinerary_id})


def _json_safe(value):
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, (datetime, date)):
        return value.isoformat(sep=' ') if isinstance(value, datetime) else value.isoformat()
    return value


def _load_itinerary_contents(session, itinerary_id):
    """Read an itinerary's flights, hotels and attractions from the database."""
    flights = []
    for r in session.execute(text("""
        SELECT f.flight_num, f.airline, f.from_airport, f.to_airport, f.from_city, f.to_city,
               f.departure_time, f.arrival_time, COALESCE(b.cost, f.price) AS price,
               f."class" AS travel_class,
               EXTRACT(EPOCH FROM f.duration) / 60 AS duration_minutes
        FROM adds a
        JOIN booking b ON b.booking_id = a.booking_id
        JOIN comeswith c ON c.booking_id = a.booking_id
        JOIN flights f ON f.flight_num = c.flight_num
        WHERE a.itinerary_id = :i
        ORDER BY f.departure_time NULLS LAST, f.flight_num
    """), {'i': itinerary_id}).mappings():
        row = {k: _json_safe(v) for k, v in dict(r).items()}
        if row.get('duration_minutes') is not None:
            row['duration'] = int(row['duration_minutes'])
        row.pop('duration_minutes', None)
        row['price'] = float(row['price'] or 0)
        flights.append(row)

    items = []
    for r in session.execute(text("""
        SELECT acc.name, acc.address, acc.rating, acc.check_in_date, acc.check_out_date,
               COALESCE(b.cost, 0) AS cost
        FROM adds a
        JOIN has h ON h.booking_id = a.booking_id
        JOIN accommodations acc ON acc.reservation_id = h.reservation_id
        JOIN booking b ON b.booking_id = a.booking_id
        WHERE a.itinerary_id = :i
        ORDER BY acc.reservation_id
    """), {'i': itinerary_id}).mappings():
        row = {k: _json_safe(v) for k, v in dict(r).items()}
        row['cost'] = float(row['cost'] or 0)
        row['type'] = 'hotel'
        items.append(row)

    for r in session.execute(text("""
        SELECT at.name, at.location, at.description, COALESCE(at.price, 0) AS cost
        FROM includes i
        JOIN attractions at ON at.name = i.name
        WHERE i.itinerary_id = :i
        ORDER BY at.name
    """), {'i': itinerary_id}).mappings():
        row = {k: _json_safe(v) for k, v in dict(r).items()}
        row['cost'] = float(row['cost'] or 0)
        row['type'] = 'attraction'
        items.append(row)

    breakdown = {'flights': 0.0, 'hotels': 0.0, 'attractions': 0.0, 'other': 0.0}
    for f in flights:
        breakdown['flights'] += f['price']
    for i in items:
        breakdown['hotels' if i['type'] == 'hotel' else 'attractions'] += i['cost']
    total = sum(breakdown.values())
    return {
        'itinerary_id': itinerary_id,
        'total_cost': round(total, 2),
        'breakdown': {k: round(v, 2) for k, v in breakdown.items()},
        'saved_flights': flights,
        'saved_items': items,
        'flight_count': len(flights),
        'item_count': len(items),
    }


def _parse_datetime(s):
    if not s:
        return None
    try:
        # accept ISO format
        return datetime.fromisoformat(s)
    except Exception:
        return None


def _timedelta_to_seconds(td):
    """Convert timedelta to total seconds (int) for JSON serialization, or None."""
    if td is None:
        return None
    if isinstance(td, timedelta):
        return int(td.total_seconds())
    return td


def _duration_for_db(model_cls, minutes):
    """Convert integer minutes into the type the `duration` column expects.

    The flights.duration column is an INTERVAL in Postgres (needs a timedelta),
    but may be a plain integer column in other databases (e.g. local SQLite).
    """
    if minutes is None:
        return None
    try:
        # Postgres INTERVAL (and SQLAlchemy Interval) map to datetime.timedelta
        is_interval = model_cls.__table__.c.duration.type.python_type is timedelta
    except Exception:
        is_interval = False
    return timedelta(minutes=int(minutes)) if is_interval else int(minutes)


def _parse_iso_duration_to_minutes(s):
    """Parse ISO-8601 duration strings like 'PT31H40M' or 'PT13H20M' into integer minutes.
    Returns an int number of minutes, or None if it can't be parsed.
    Also accepts 'HH:MM' or numeric minute values as strings/ints.
    """
    if s is None:
        return None
    try:
        # already numeric
        if isinstance(s, (int, float)):
            return int(s)

        sval = str(s).strip()

        # ISO 8601 duration: PT#H#M#S
        m = re.match(r'^P(T)?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$', sval)
        if m:
            hours = int(m.group(2)) if m.group(2) else 0
            minutes = int(m.group(3)) if m.group(3) else 0
            seconds = int(m.group(4)) if m.group(4) else 0
            total = hours * 60 + minutes + (seconds // 60)
            return int(total)

        # HH:MM or H:MM:SS
        if ':' in sval:
            parts = sval.split(':')
            if len(parts) >= 2:
                h = int(parts[0])
                mpart = int(parts[1])
                ssec = int(parts[2]) if len(parts) > 2 else 0
                return h * 60 + mpart + (ssec // 60)

        # plain number -> interpret as minutes
        if re.match(r'^\d+$', sval):
            return int(sval)

        return None
    except Exception:
        return None


@bp.route('', methods=['POST'])
@jwt_required()
def create_itinerary():
    user_id = get_jwt_identity()
    if not user_id:
        return jsonify({'msg': 'invalid token'}), 401
    try:
        user_id = int(user_id)
    except (ValueError, TypeError):
        return jsonify({'msg': 'invalid token'}), 401

    data = request.get_json() or {}
    activity_start_time = _parse_datetime(data.get('activity_start_time'))
    total_cost = data.get('total_cost')
    title = data.get('title', '').strip() if data.get('title') else None

    Itinerary = get_class('itinerary')
    session = get_session()
    try:
        itinerary_kwargs = {'user_id': user_id}
        if activity_start_time is not None:
            itinerary_kwargs['activity_start_time'] = activity_start_time
        if total_cost is not None:
            itinerary_kwargs['total_cost'] = total_cost
        if title:
            itinerary_kwargs['title'] = title
        
        it = Itinerary(**itinerary_kwargs)
        session.add(it)
        session.commit()
        
        result = {
            'itinerary_id': it.itinerary_id,
            'user_id': it.user_id,
            'activity_start_time': str(it.activity_start_time) if it.activity_start_time else None,
            'total_cost': float(it.total_cost) if it.total_cost is not None else None,
            'title': getattr(it, 'title', None)
        }
        return jsonify(result), 201
    except Exception as e:
        session.rollback()
        return jsonify({'msg': str(e)}), 400
    finally:
        session.close()


@bp.route('/create-from-flights', methods=['POST'])
@jwt_required()
def create_itinerary_from_flights():
    user_id = get_jwt_identity()
    if not user_id:
        return jsonify({'msg': 'invalid token'}), 401
    try:
        user_id = int(user_id)
    except (ValueError, TypeError):
        return jsonify({'msg': 'invalid token'}), 401

    data = request.get_json() or {}
    departure_date_str = data.get('departure_date', '').strip()
    return_date_str = data.get('return_date', '').strip()
    title = data.get('title', '').strip()

    if not departure_date_str or not return_date_str:
        return jsonify({'msg': 'departure_date and return_date are required'}), 400

    try:
        departure_date = date.fromisoformat(departure_date_str)
        return_date = date.fromisoformat(return_date_str)
    except ValueError:
        return jsonify({'msg': 'Invalid date format. Use YYYY-MM-DD'}), 400

    if return_date <= departure_date:
        return jsonify({'msg': 'return_date must be after departure_date'}), 400

    if not title:
        num_days = (return_date - departure_date).days
        title = f"Trip ({num_days} days)"

    Itinerary = get_class('itinerary')
    session = get_session()
    try:
        # Build itinerary kwargs based on which columns exist in the database
        itinerary_kwargs = {'user_id': user_id}
        
        if hasattr(Itinerary, 'title'):
            itinerary_kwargs['title'] = title
        
        if hasattr(Itinerary, 'start_date'):
            itinerary_kwargs['start_date'] = departure_date
        
        if hasattr(Itinerary, 'end_date'):
            itinerary_kwargs['end_date'] = return_date
        
        it = Itinerary(**itinerary_kwargs)
        
        session.add(it)
        session.commit()

        # Get the itinerary ID (handle both 'id' and 'itinerary_id' column names)
        itinerary_id = getattr(it, 'itinerary_id', None) or getattr(it, 'id', None)

        num_days = (return_date - departure_date).days
        
        # Return title from database
        saved_title = getattr(it, 'title', None)

        return jsonify({
            'itinerary_id': itinerary_id,
            'user_id': user_id,
            'title': saved_title,
            'start_date': departure_date.isoformat(),
            'end_date': return_date.isoformat(),
            'num_days': num_days
        }), 201
    except Exception as e:
        session.rollback()
        return jsonify({'msg': str(e)}), 400
    finally:
        session.close()


@bp.route('', methods=['GET'])
@jwt_required()
def list_itineraries():
    user_id = get_jwt_identity()
    if not user_id:
        return jsonify({'msg': 'invalid token'}), 401
    try:
        user_id = int(user_id)
    except (ValueError, TypeError):
        return jsonify({'msg': 'invalid token'}), 401

    Itinerary = get_class('itinerary')
    session = get_session()
    try:
        rows = session.query(Itinerary).filter_by(user_id=user_id).order_by(Itinerary.itinerary_id).all()
        ids = [it.itinerary_id for it in rows]
        counts = {i: {'flight_count': 0, 'hotel_count': 0, 'attraction_count': 0} for i in ids}
        if ids:
            queries = {
                'flight_count': "SELECT a.itinerary_id, COUNT(*) FROM adds a JOIN comeswith c ON c.booking_id = a.booking_id WHERE a.itinerary_id IN :ids GROUP BY a.itinerary_id",
                'hotel_count': "SELECT a.itinerary_id, COUNT(*) FROM adds a JOIN has h ON h.booking_id = a.booking_id WHERE a.itinerary_id IN :ids GROUP BY a.itinerary_id",
                'attraction_count': "SELECT itinerary_id, COUNT(*) FROM includes WHERE itinerary_id IN :ids GROUP BY itinerary_id",
            }
            for key, sql in queries.items():
                for iid, n in session.execute(text(sql).bindparams(bindparam('ids', expanding=True)), {'ids': ids}):
                    counts[iid][key] = n
        out = []
        for it in rows:
            item = {
                'itinerary_id': it.itinerary_id,
                'user_id': it.user_id,
                'activity_start_time': str(it.activity_start_time) if it.activity_start_time else None,
                'total_cost': float(it.total_cost) if it.total_cost is not None else None
            }
            # Include additional fields if they exist
            if hasattr(it, 'title') and it.title:
                item['title'] = it.title
            if hasattr(it, 'start_date') and it.start_date:
                item['start_date'] = str(it.start_date)
            if hasattr(it, 'end_date') and it.end_date:
                item['end_date'] = str(it.end_date)
            if hasattr(it, 'created_at') and it.created_at:
                item['created_at'] = str(it.created_at)
            item.update(counts.get(it.itinerary_id, {}))
            out.append(item)
        return jsonify(out), 200
    finally:
        session.close()


@bp.route('/<int:itinerary_id>', methods=['GET'])
@jwt_required()
def get_itinerary(itinerary_id):
    user_id = get_jwt_identity()
    if not user_id:
        return jsonify({'msg': 'invalid token'}), 401
    try:
        user_id = int(user_id)
    except (ValueError, TypeError):
        return jsonify({'msg': 'invalid token'}), 401

    Itinerary = get_class('itinerary')
    session = get_session()
    try:
        it = session.query(Itinerary).filter_by(itinerary_id=itinerary_id, user_id=user_id).first()
        if not it:
            return jsonify({'msg': 'not found or unauthorized'}), 404
        
        result = {
            'itinerary_id': it.itinerary_id,
            'user_id': it.user_id,
            'activity_start_time': str(it.activity_start_time) if it.activity_start_time else None,
            'total_cost': float(it.total_cost) if it.total_cost is not None else None
        }
        # Include additional fields if they exist
        if hasattr(it, 'title') and it.title:
            result['title'] = it.title
        if hasattr(it, 'start_date') and it.start_date:
            result['start_date'] = str(it.start_date)
        if hasattr(it, 'end_date') and it.end_date:
            result['end_date'] = str(it.end_date)
        
        return jsonify(result), 200
    finally:
        session.close()


@bp.route('/<int:itinerary_id>', methods=['PUT'])
@jwt_required()
def update_itinerary(itinerary_id):
    user_id = _get_user_id()
    if not user_id:
        return jsonify({'msg': 'invalid token'}), 401

    data = request.get_json() or {}
    activity_start_time = _parse_datetime(data.get('activity_start_time'))
    total_cost = data.get('total_cost')

    # Validate optional title / date fields up front
    title = None
    if 'title' in data:
        title = (data.get('title') or '').strip()
        if not title:
            return jsonify({'msg': 'title cannot be empty'}), 400
        title = title[:200]

    start_date = end_date = None
    try:
        if data.get('start_date'):
            start_date = date.fromisoformat(str(data['start_date'])[:10])
        if data.get('end_date'):
            end_date = date.fromisoformat(str(data['end_date'])[:10])
    except ValueError:
        return jsonify({'msg': 'Invalid date format. Use YYYY-MM-DD'}), 400

    Itinerary = get_class('itinerary')
    session = get_session()
    try:
        it = session.query(Itinerary).filter_by(itinerary_id=itinerary_id, user_id=user_id).first()
        if not it:
            return jsonify({'msg': 'not found or unauthorized'}), 404

        # Validate the resulting date range (use existing value when only one is sent)
        new_start = start_date or getattr(it, 'start_date', None)
        new_end = end_date or getattr(it, 'end_date', None)
        if new_start and new_end and (start_date or end_date):
            if isinstance(new_start, datetime):
                new_start = new_start.date()
            if isinstance(new_end, datetime):
                new_end = new_end.date()
            if new_end < new_start:
                return jsonify({'msg': 'end_date must be on or after start_date'}), 400

        if activity_start_time is not None:
            it.activity_start_time = activity_start_time
        if total_cost is not None:
            it.total_cost = total_cost
        if title is not None and hasattr(it, 'title'):
            it.title = title
        if start_date is not None and hasattr(it, 'start_date'):
            it.start_date = start_date
        if end_date is not None and hasattr(it, 'end_date'):
            it.end_date = end_date
        session.commit()

        result = {'msg': 'updated', 'itinerary_id': itinerary_id}
        for field in ('title', 'start_date', 'end_date'):
            value = getattr(it, field, None)
            if value:
                result[field] = str(value)
        return jsonify(result), 200
    except Exception as e:
        session.rollback()
        return jsonify({'msg': str(e)}), 400
    finally:
        session.close()


@bp.route('/<int:itinerary_id>', methods=['DELETE'])
@jwt_required()
def delete_itinerary(itinerary_id):
    user_id = _get_user_id()
    if not user_id:
        return jsonify({'msg': 'invalid token'}), 401

    Itinerary = get_class('itinerary')
    session = get_session()
    try:
        it = session.query(Itinerary).filter_by(itinerary_id=itinerary_id, user_id=user_id).first()
        if not it:
            return jsonify({'msg': 'not found or unauthorized'}), 404
        _clear_itinerary_contents(session, itinerary_id)
        session.execute(text("DELETE FROM plans WHERE itinerary_id = :i"), {'i': itinerary_id})
        session.delete(it)
        session.commit()
        return jsonify({'msg': 'deleted'}), 200
    except Exception as e:
        session.rollback()
        return jsonify({'msg': str(e)}), 400
    finally:
        session.close()


@bp.route('/<int:itinerary_id>/contents', methods=['GET'])
@jwt_required()
def get_itinerary_contents(itinerary_id):
    """Flights, hotels and attractions saved in the database for an itinerary."""
    user_id = _get_user_id()
    if not user_id:
        return jsonify({'msg': 'invalid token'}), 401

    Itinerary = get_class('itinerary')
    session = get_session()
    try:
        it = session.query(Itinerary).filter_by(itinerary_id=itinerary_id, user_id=user_id).first()
        if not it:
            return jsonify({'msg': 'not found or unauthorized'}), 404
        return jsonify(_load_itinerary_contents(session, itinerary_id)), 200
    finally:
        session.close()


@bp.route('/<int:itinerary_id>/time-slots', methods=['GET'])
@jwt_required()
def get_time_slots(itinerary_id):
    user_id = _get_user_id()
    if not user_id:
        return jsonify({'msg': 'invalid token'}), 401

    Itinerary = get_class('itinerary')
    session = get_session()
    try:
        # Handle both 'itinerary_id' and 'id' column names
        itinerary_filter = {}
        if hasattr(Itinerary, 'itinerary_id'):
            itinerary_filter['itinerary_id'] = itinerary_id
        elif hasattr(Itinerary, 'id'):
            itinerary_filter['id'] = itinerary_id
        else:
            return jsonify({'msg': 'Cannot determine itinerary ID column'}), 500
        
        itinerary_filter['user_id'] = user_id
        it = session.query(Itinerary).filter_by(**itinerary_filter).first()
        if not it:
            return jsonify({'msg': 'not found or unauthorized'}), 404

        # Get start and end dates
        start_date = None
        end_date = None
        if hasattr(it, 'start_date') and it.start_date:
            start_date = it.start_date if isinstance(it.start_date, date) else date.fromisoformat(str(it.start_date))
        if hasattr(it, 'end_date') and it.end_date:
            end_date = it.end_date if isinstance(it.end_date, date) else date.fromisoformat(str(it.end_date))

        if not start_date or not end_date:
            return jsonify({'msg': 'Itinerary must have start_date and end_date'}), 400

        num_days = (end_date - start_date).days + 1

        # Get existing items
        ItineraryItem = get_class('itinerary_item')
        items = session.query(ItineraryItem).filter_by(itinerary_id=itinerary_id).all()

        # Build items by day
        items_by_day = {}
        for item in items:
            day_num = getattr(item, 'day_number', 1)
            if day_num not in items_by_day:
                items_by_day[day_num] = []
            
            item_dict = {}
            for key in item.__table__.columns.keys():
                value = getattr(item, key)
                if isinstance(value, datetime):
                    item_dict[key] = value.isoformat()
                else:
                    item_dict[key] = value
            items_by_day[day_num].append(item_dict)

        # Generate 24-hour time slots for each day
        days = []
        for day_num in range(1, num_days + 1):
            slots = []
            for hour in range(24):
                slot_start = f"{hour:02d}:00"
                slot_end = f"{(hour + 1) % 24:02d}:00"
                
                # Find items in this time slot
                slot_items = []
                for item in items_by_day.get(day_num, []):
                    item_time = item.get('time', '')
                    if item_time:
                        try:
                            item_hour, item_min = map(int, item_time.split(':'))
                            if item_hour == hour:
                                slot_items.append(item)
                        except (ValueError, AttributeError):
                            pass
                
                slots.append({
                    'start': slot_start,
                    'end': slot_end,
                    'items': slot_items,
                    'occupied': len(slot_items) > 0
                })
            
            days.append({
                'day': day_num,
                'date': (start_date + timedelta(days=day_num - 1)).isoformat(),
                'slots': slots
            })

        return jsonify({
            'itinerary_id': itinerary_id,
            'start_date': start_date.isoformat(),
            'end_date': end_date.isoformat(),
            'num_days': num_days,
            'days': days
        }), 200
    finally:
        session.close()


@bp.route('/<int:itinerary_id>/budget', methods=['GET', 'POST'])
@jwt_required()
def calculate_budget(itinerary_id):
    """
    Returns basic budget info. Detailed breakdown should come from localStorage 
    (stored from /save response). This is a fallback for when localStorage is empty.
    """
    user_id = _get_user_id()
    if not user_id:
        return jsonify({'msg': 'invalid token'}), 401

    Itinerary = get_class('itinerary')
    session = get_session()
    try:
        it = session.query(Itinerary).filter_by(itinerary_id=itinerary_id, user_id=user_id).first()
        if not it:
            return jsonify({'msg': 'not found or unauthorized'}), 404
        
        total_budget = float(it.total_cost) if hasattr(it, 'total_cost') and it.total_cost else 0.0
        
        # Simple fallback breakdown - detailed breakdown comes from localStorage
        # which has the correct data from the /save endpoint
        breakdown = {
            'flights': total_budget,  # Assume all cost is flights as fallback
            'hotels': 0.0,
            'attractions': 0.0,
            'other': 0.0
        }
        
        return jsonify({
            'itinerary_id': itinerary_id,
            'total_budget': round(total_budget, 2),
            'breakdown': {k: round(float(v), 2) for k, v in breakdown.items()},
            'item_count': 0
        }), 200
    finally:
        session.close()


@bp.route('/<int:itinerary_id>/items', methods=['GET'])
@jwt_required()
def get_itinerary_items(itinerary_id):
    user_id = _get_user_id()
    if not user_id:
        return jsonify({'msg': 'invalid token'}), 401

    Itinerary = get_class('itinerary')
    session = get_session()
    try:
        it = session.query(Itinerary).filter_by(itinerary_id=itinerary_id, user_id=user_id).first()
        if not it:
            return jsonify({'msg': 'not found or unauthorized'}), 404
        
        # Items are stored in localStorage on frontend
        # Return empty list - frontend manages pending items
        return jsonify({'items': []}), 200
    finally:
        session.close()


def _check_time_conflict(items, day_number, start_time, duration_minutes):
    """Check if a time slot conflicts with existing items"""
    if not start_time or not duration_minutes:
        return None, None
    
    try:
        # Parse start time (HH:MM format)
        start_hour, start_min = map(int, start_time.split(':'))
        start_total_minutes = start_hour * 60 + start_min
        end_total_minutes = start_total_minutes + duration_minutes
        
        # Check against existing items on the same day
        for item in items:
            if item.get('day_number') != day_number:
                continue
            
            item_time = item.get('time', '')
            item_duration = item.get('duration_minutes', 0)
            
            if not item_time or not item_duration:
                continue
            
            try:
                item_hour, item_min = map(int, item_time.split(':'))
                item_start = item_hour * 60 + item_min
                item_end = item_start + item_duration
                
                # Check for overlap
                if not (end_total_minutes <= item_start or start_total_minutes >= item_end):
                    return {
                        'conflicts_with': item.get('item_name', 'Unknown'),
                        'conflict_time': item_time,
                        'conflict_duration': item_duration
                    }, item
            except (ValueError, AttributeError):
                continue
        
        return None, None
    except (ValueError, AttributeError):
        return None, None


@bp.route('/<int:itinerary_id>/items', methods=['POST'])
@jwt_required()
def add_itinerary_item(itinerary_id):
    user_id = _get_user_id()
    if not user_id:
        return jsonify({'msg': 'invalid token'}), 401

    data = request.get_json() or {}
    item_type = data.get('item_type')  # 'attraction', 'hotel', 'flight'
    item_name = data.get('item_name', '')
    estimated_cost = data.get('estimated_cost', 0.0)

    Itinerary = get_class('itinerary')
    session = get_session()
    try:
        it = session.query(Itinerary).filter_by(itinerary_id=itinerary_id, user_id=user_id).first()
        if not it:
            return jsonify({'msg': 'not found or unauthorized'}), 404
        
        # Items are stored temporarily in frontend localStorage
        # Return success - actual storage happens on save
        return jsonify({
            'item': {
                'itinerary_id': itinerary_id,
                'name': item_name,
                'item_type': item_type,
                'estimated_cost': estimated_cost
            }
        }), 201
    except Exception as e:
        session.rollback()
        return jsonify({'msg': str(e)}), 400
    finally:
        session.close()


@bp.route('/<int:itinerary_id>/items/<int:item_id>', methods=['PUT'])
@jwt_required()
def update_itinerary_item(itinerary_id, item_id):
    user_id = _get_user_id()
    if not user_id:
        return jsonify({'msg': 'invalid token'}), 401

    data = request.get_json() or {}

    Itinerary = get_class('itinerary')
    session = get_session()
    try:
        it = session.query(Itinerary).filter_by(itinerary_id=itinerary_id, user_id=user_id).first()
        if not it:
            return jsonify({'msg': 'not found or unauthorized'}), 404
        
        try:
            ItineraryItem = get_class('itinerary_item')
            item = session.query(ItineraryItem).filter_by(
                item_id=item_id,
                itinerary_id=itinerary_id
            ).first()
            
            if not item:
                return jsonify({'msg': 'item not found'}), 404
            
            # Update fields that are provided
            updatable_fields = ['item_name', 'estimated_cost', 'day_number', 'time', 'duration_minutes', 'item_order', 'metadata']
            for field in updatable_fields:
                if field in data and hasattr(item, field):
                    setattr(item, field, data[field])
            
            session.commit()
            return jsonify({'msg': 'updated'}), 200
        except (RuntimeError, AttributeError) as e:
            return jsonify({'msg': 'itinerary_item table not found', 'error': str(e)}), 500
    except Exception as e:
        session.rollback()
        return jsonify({'msg': str(e)}), 400
    finally:
        session.close()
   
@bp.route('/<int:itinerary_id>/items/<int:item_id>', methods=['DELETE'])
@jwt_required()
def delete_itinerary_item(itinerary_id, item_id):
    user_id = _get_user_id()
    if not user_id:
        return jsonify({'msg': 'invalid token'}), 401

    Itinerary = get_class('itinerary')
    session = get_session()
    try:
        it = session.query(Itinerary).filter_by(itinerary_id=itinerary_id, user_id=user_id).first()
        if not it:
            return jsonify({'msg': 'not found or unauthorized'}), 404
        
        try:
            ItineraryItem = get_class('itinerary_item')
            item = session.query(ItineraryItem).filter_by(
                item_id=item_id,
                itinerary_id=itinerary_id
            ).first()
            
            if not item:
                return jsonify({'msg': 'item not found'}), 404
            
            session.delete(item)
            session.commit()
            return jsonify({'msg': 'deleted'}), 200
        except (RuntimeError, AttributeError) as e:
            return jsonify({'msg': 'itinerary_item table not found', 'error': str(e)}), 500
    except Exception as e:
        session.rollback()
        return jsonify({'msg': str(e)}), 400
    finally:
        session.close()


@bp.route('/<int:itinerary_id>/flights', methods=['POST'])
@jwt_required()
def add_flight_to_itinerary(itinerary_id):
    user_id = _get_user_id()
    if not user_id:
        return jsonify({'msg': 'invalid token'}), 401

    data = request.get_json() or {}
    
    Itinerary = get_class('itinerary')
    session = get_session()
    try:
        it = session.query(Itinerary).filter_by(itinerary_id=itinerary_id, user_id=user_id).first()
        if not it:
            return jsonify({'msg': 'not found or unauthorized'}), 404
        
        # Add flight to flights table
        try:
            Flight = get_class('flights')
            
            # Extract flight data with placeholder values for missing fields
            # Truncate flight_num to 20 chars max for database constraint
            raw_flight_num = data.get('flight_number', data.get('flight_id', 'N/A')) if data.get('flight_number', data.get('flight_id')) else 'N/A'
            flight_data = {
                'flight_num': str(raw_flight_num)[:20],
                'airline': data.get('airline', 'Unknown')[:50] if data.get('airline') else 'Unknown',
                'departure_time': data.get('departure_date', data.get('departure_time')),
                'arrival_time': data.get('arrival_date', data.get('arrival_time')),
                'from_city': data.get('origin_city', data.get('origin', 'Unknown'))[:50] if data.get('origin_city', data.get('origin')) else 'Unknown',
                'to_city': data.get('destination_city', data.get('destination', 'Unknown'))[:50] if data.get('destination_city', data.get('destination')) else 'Unknown',
                'from_airport': data.get('origin', 'N/A')[:10] if data.get('origin') else 'N/A',
                'to_airport': data.get('destination', 'N/A')[:10] if data.get('destination') else 'N/A',
                'price': float(data.get('price', 0)) if data.get('price') else 0.0,
            }
            
            # Handle class field (might be named differently)
            if hasattr(Flight, 'class_'):
                flight_data['class_'] = data.get('travel_class', data.get('cabin_class', 'Economy'))[:20]
            elif hasattr(Flight, 'flight_class'):
                flight_data['flight_class'] = data.get('travel_class', data.get('cabin_class', 'Economy'))[:20]
            
            duration_str = data.get('duration', '')
            if hasattr(Flight, 'duration'):
                duration_minutes = _parse_iso_duration_to_minutes(duration_str)
                flight_data['duration'] = _duration_for_db(Flight, duration_minutes)
            
            flight = Flight(**flight_data)
            session.add(flight)
            session.commit()
            
            # Return flight info (convert timedelta to seconds for JSON serialization)
            flight_id = getattr(flight, 'flight_id', None) or getattr(flight, 'id', None)
            response_data = flight_data.copy()
            if 'duration' in response_data:
                response_data['duration'] = _timedelta_to_seconds(response_data['duration'])
            return jsonify({
                'flight': {
                    'flight_id': flight_id,
                    **response_data
                }
            }), 201
        except (RuntimeError, AttributeError) as e:
            return jsonify({'msg': f'flights table error: {str(e)}'}), 500
    except Exception as e:
        session.rollback()
        return jsonify({'msg': str(e)}), 400
    finally:
        session.close()


@bp.route('/<int:itinerary_id>/save', methods=['POST'])
@jwt_required()
def save_itinerary(itinerary_id):
    user_id = _get_user_id()
    if not user_id:
        return jsonify({'msg': 'invalid token'}), 401

    data = request.get_json() or {}
    items = data.get('items', [])
    flights = data.get('flights', [])
    
    Itinerary = get_class('itinerary')
    session = get_session()
    try:
        it = session.query(Itinerary).filter_by(itinerary_id=itinerary_id, user_id=user_id).first()
        if not it:
            return jsonify({'msg': 'not found or unauthorized'}), 404
        
        # Saving replaces the itinerary's contents, so clear the old links first
        _clear_itinerary_contents(session, itinerary_id)
        linked_flights = {}   # flight_num -> price
        hotels_to_save = []   # (name, cost)
        attractions_to_save = {}  # name -> cost (deduplicated)

        total_cost = 0.0
        saved_items = []
        saved_flights = []
        breakdown = {
            'flights': 0.0,
            'hotels': 0.0,
            'attractions': 0.0,
            'other': 0.0
        }
        
        # Save flights to flights table (avoid duplicates)
        try:
            Flight = get_class('flights')

            # Precompute flight_num values for all incoming flights
            incoming_nums = []
            computed_records = []
            for flight_data in flights:
                raw_fnum = flight_data.get('flight_number', flight_data.get('flight_id', 'N/A'))
                fnum = str(raw_fnum)[:20]  # Truncate to 20 characters
                incoming_nums.append(fnum)
                computed_records.append((fnum, flight_data))

            # Query DB for any existing flight_nums to avoid duplicates
            existing_nums = set()
            try:
                col = getattr(Flight, 'flight_num')
                q = session.query(col).filter(col.in_(incoming_nums)).all()
                existing_nums = set([r[0] for r in q if r and r[0]])
            except Exception:
                existing_nums = set()

            added_nums = set()

            for fnum, flight_data in computed_records:
                price = float(flight_data.get('price', 0)) if flight_data.get('price') else 0.0
                if fnum in linked_flights:
                    continue  # same flight listed twice
                linked_flights[fnum] = price
                total_cost += price
                breakdown['flights'] += price

                flight_record = {
                    'flight_num': fnum,
                    'airline': str(flight_data.get('airline', 'Unknown'))[:50],
                    'departure_time': flight_data.get('departure_date', flight_data.get('departure_time')),
                    'arrival_time': flight_data.get('arrival_date', flight_data.get('arrival_time')),
                    'from_city': str(flight_data.get('origin_city', flight_data.get('origin', 'Unknown')))[:50],
                    'to_city': str(flight_data.get('destination_city', flight_data.get('destination', 'Unknown')))[:50],
                    'from_airport': str(flight_data.get('origin', 'N/A'))[:10],
                    'to_airport': str(flight_data.get('destination', 'N/A'))[:10],
                    'price': price,
                }
                
                # Handle class field
                if hasattr(Flight, 'class_'):
                    flight_record['class_'] = str(flight_data.get('travel_class', 'Economy'))[:20]
                elif hasattr(Flight, 'flight_class'):
                    flight_record['flight_class'] = str(flight_data.get('travel_class', 'Economy'))[:20]

                duration_minutes = None
                if hasattr(Flight, 'duration'):
                    duration_minutes = _parse_iso_duration_to_minutes(flight_data.get('duration', ''))
                    flight_record['duration'] = int(duration_minutes) if duration_minutes is not None else None

                # Skip if DB already contains this flight_num or we've already added it in this batch
                if fnum in existing_nums or fnum in added_nums:
                    saved_flights.append(flight_record.copy())
                    continue

                try:
                    # The JSON response keeps integer minutes; the DB gets the column's native type
                    db_record = dict(flight_record)
                    if 'duration' in db_record:
                        db_record['duration'] = _duration_for_db(Flight, duration_minutes)
                    flight = Flight(**db_record)
                    session.add(flight)
                    added_nums.add(fnum)
                    saved_flights.append(flight_record.copy())
                except Exception as e:
                    # If insertion fails, log and continue
                    print(f"Error adding flight record: {e}")
        except Exception as e:
            print(f"Error saving flights: {e}")

        # Make sure new flights exist before linking bookings to them
        session.flush()
        for fnum, price in linked_flights.items():
            booking_id = session.execute(
                text("INSERT INTO booking (cost) VALUES (:c) RETURNING booking_id"), {'c': price}).scalar()
            session.execute(text("INSERT INTO comeswith (booking_id, flight_num) VALUES (:b, :f)"),
                            {'b': booking_id, 'f': fnum})
            session.execute(text("INSERT INTO adds (itinerary_id, booking_id) VALUES (:i, :b)"),
                            {'i': itinerary_id, 'b': booking_id})

        for item in items:
            cost = float(item.get('price', item.get('estimated_cost', 0))) if item.get('price', item.get('estimated_cost')) else 0.0
            total_cost += cost
            item_type = item.get('type', item.get('item_type', 'other'))
            if isinstance(item_type, str):
                item_type = item_type.lower().strip()
            else:
                item_type = 'other'
            
            if item_type in ['hotel', 'hotels', 'accommodation']:
                breakdown['hotels'] += cost
            elif item_type in ['attraction', 'attractions', 'poi', 'point of interest']:
                breakdown['attractions'] += cost
            else:
                breakdown['other'] += cost
            
            item_name = str(item.get('name', 'Unknown'))[:100] or 'Unknown'
            if item_type in ['hotel', 'hotels', 'accommodation']:
                hotels_to_save.append((item_name, cost))
            else:
                if item_name in attractions_to_save:
                    # same attraction added twice: count it once
                    total_cost -= cost
                    breakdown['attractions' if item_type in ['attraction', 'attractions', 'poi', 'point of interest'] else 'other'] -= cost
                    continue
                attractions_to_save[item_name] = cost

            saved_items.append({'name': item.get('name', 'Unknown'), 'cost': cost, 'type': item_type})

        # Hotels -> accommodations + booking + has + adds
        nights = _nights_for(it)
        check_in = getattr(it, 'start_date', None)
        check_out = getattr(it, 'end_date', None)
        for name, cost in hotels_to_save:
            reservation_id = session.execute(text(
                "INSERT INTO accommodations (name, type, price_per_night, check_in_date, check_out_date) "
                "VALUES (:n, 'hotel', :p, :ci, :co) RETURNING reservation_id"),
                {'n': name, 'p': round(cost / nights, 2), 'ci': check_in, 'co': check_out}).scalar()
            booking_id = session.execute(
                text("INSERT INTO booking (cost) VALUES (:c) RETURNING booking_id"), {'c': cost}).scalar()
            session.execute(text("INSERT INTO has (reservation_id, booking_id) VALUES (:r, :b)"),
                            {'r': reservation_id, 'b': booking_id})
            session.execute(text("INSERT INTO adds (itinerary_id, booking_id) VALUES (:i, :b)"),
                            {'i': itinerary_id, 'b': booking_id})

        # Attractions -> attractions (shared by name) + includes
        for name, cost in attractions_to_save.items():
            session.execute(text(
                "INSERT INTO attractions (name, price) VALUES (:n, :p) "
                "ON CONFLICT (name) DO UPDATE SET price = EXCLUDED.price"), {'n': name, 'p': cost})
            session.execute(text(
                "INSERT INTO includes (itinerary_id, name) VALUES (:i, :n) ON CONFLICT DO NOTHING"),
                {'i': itinerary_id, 'n': name})

        if hasattr(it, 'total_cost'):
            it.total_cost = total_cost
        
        session.commit()
        
        return jsonify({
            'itinerary_id': itinerary_id,
            'total_cost': round(total_cost, 2),
            'breakdown': {k: round(v, 2) for k, v in breakdown.items()},
            'saved_flights': saved_flights,
            'saved_items': saved_items,
            'flight_count': len(saved_flights),
            'item_count': len(saved_items)
        }), 200
    except Exception as e:
        session.rollback()
        return jsonify({'msg': str(e)}), 400
    finally:
        session.close()


@bp.route('/<int:itinerary_id>/items/reorder', methods=['PUT'])
@jwt_required()
def reorder_itinerary_items(itinerary_id):
    user_id = _get_user_id()
    if not user_id:
        return jsonify({'msg': 'invalid token'}), 401

    data = request.get_json() or {}
    item_orders = data.get('item_orders', [])  # List of {item_id: new_order}
    
    if not item_orders:
        return jsonify({'msg': 'item_orders required'}), 400

    Itinerary = get_class('itinerary')
    session = get_session()
    try:
        it = session.query(Itinerary).filter_by(itinerary_id=itinerary_id, user_id=user_id).first()
        if not it:
            return jsonify({'msg': 'not found or unauthorized'}), 404
        
        try:
            ItineraryItem = get_class('itinerary_item')

            # Update order for each item
            for order_data in item_orders:
                item_id = order_data.get('item_id')
                new_order = order_data.get('item_order')

                if item_id and new_order is not None:
                    item = session.query(ItineraryItem).filter_by(
                        item_id=item_id,
                        itinerary_id=itinerary_id
                    ).first()

                    if item and hasattr(item, 'item_order'):
                        item.item_order = new_order

            session.commit()
            return jsonify({'msg': 'reordered'}), 200
        except (RuntimeError, AttributeError) as e:
            return jsonify({'msg': 'itinerary_item table not found', 'error': str(e)}), 500
    except Exception as e:
            session.rollback()
            return jsonify({'msg': str(e)}), 400
    finally:
            session.close()