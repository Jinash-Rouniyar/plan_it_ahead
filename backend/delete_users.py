"""Delete users (and everything that depends on them) from the database.

Foreign keys are discovered from the live schema, so child rows (itineraries,
itinerary items, matches, conversations, messages, ...) are removed first and
no foreign-key errors occur.

Usage (from the backend/ folder, with DATABASE_URL set in .env):

    python delete_users.py                 # dry run: shows what WOULD be deleted
    python delete_users.py --apply         # actually deletes (single transaction)
    python delete_users.py --ids 1 9 10    # choose different user ids

By default it targets the demo accounts that still have plaintext passwords:
    1  rouniyarjinash123@gmail.com
    9  abc@gmail.com
    10 john@gmail.com
A user is only deleted if its email matches the expected one, so a wrong id
can never remove the wrong person.
"""
import argparse
import os
import sys

from dotenv import load_dotenv
from sqlalchemy import MetaData, bindparam, create_engine, func, select, text, tuple_

load_dotenv()

EXPECTED = {
    1: 'rouniyarjinash123@gmail.com',
    9: 'abc@gmail.com',
    10: 'john@gmail.com',
}

# Columns that point at a user even if the DB has no declared foreign key
USER_COLUMNS = {'user_id', 'user1_id', 'user2_id', 'sender_id', 'receiver_id', 'owner_id'}


def purge(conn, md, table, cond, stack, report):
    """Delete rows of `table` matching `cond`, children first."""
    stack = stack | {table.name}
    for child in md.tables.values():
        if child.name in stack:
            continue  # avoid cycles / self references
        for fk in child.foreign_key_constraints:
            if fk.referred_table.name != table.name:
                continue
            child_cols = list(fk.columns)
            parent_cols = [e.column for e in fk.elements]
            sub = select(*parent_cols).where(cond)
            child_cond = (
                child_cols[0].in_(sub) if len(child_cols) == 1
                else tuple_(*child_cols).in_(sub)
            )
            purge(conn, md, child, child_cond, stack, report)

    result = conn.execute(table.delete().where(cond))
    if result.rowcount:
        report[table.name] = report.get(table.name, 0) + result.rowcount


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--ids', type=int, nargs='+', default=list(EXPECTED))
    parser.add_argument('--apply', action='store_true', help='commit the deletion (default is a dry run)')
    args = parser.parse_args()

    db_url = os.getenv('DATABASE_URL')
    if not db_url:
        sys.exit('DATABASE_URL not set. Add it to backend/.env or export it first.')

    engine = create_engine(db_url)
    md = MetaData()
    md.reflect(bind=engine)
    users = md.tables['users']
    pk = users.c.user_id

    with engine.connect() as conn:
        trans = conn.begin()
        try:
            rows = conn.execute(select(pk, users.c.name, users.c.email).where(pk.in_(args.ids))).fetchall()
            found = {r[0]: r for r in rows}
            targets = []
            for uid in args.ids:
                row = found.get(uid)
                if row is None:
                    print(f'  user {uid}: not found (skipping)')
                elif uid in EXPECTED and row[2] != EXPECTED[uid]:
                    print(f'  user {uid}: email is {row[2]!r}, expected {EXPECTED[uid]!r} (skipping)')
                else:
                    print(f'  user {uid}: {row[1]} <{row[2]}> -> will delete')
                    targets.append(uid)

            if not targets:
                print('Nothing to delete.')
                trans.rollback()
                return

            report = {}
            cond = pk.in_(targets)

            # 0) Bookings, hotels and attraction links hang *off* itineraries (the link
            #    tables point at booking/accommodations, not the other way round), so
            #    foreign-key tracing alone would leave them orphaned. Remove them first.
            if {'itinerary', 'adds', 'booking'} <= set(md.tables):
                itin_ids = [r[0] for r in conn.execute(
                    text("SELECT itinerary_id FROM itinerary WHERE user_id IN :u")
                    .bindparams(bindparam('u', expanding=True)), {'u': targets})]
                if itin_ids:
                    def run(sql, **params):
                        res = conn.execute(text(sql).bindparams(*[bindparam(k, expanding=True) for k in params]), params)
                        return res

                    booking_ids = [r[0] for r in run("SELECT booking_id FROM adds WHERE itinerary_id IN :i", i=itin_ids)]
                    if booking_ids:
                        reservation_ids = [r[0] for r in run("SELECT reservation_id FROM has WHERE booking_id IN :b", b=booking_ids)]
                        for table in ('comeswith', 'has'):
                            n = run(f"DELETE FROM {table} WHERE booking_id IN :b", b=booking_ids).rowcount
                            if n:
                                report[table] = report.get(table, 0) + n
                        n = run("DELETE FROM adds WHERE itinerary_id IN :i", i=itin_ids).rowcount
                        report['adds'] = report.get('adds', 0) + n
                        n = run("DELETE FROM booking WHERE booking_id IN :b", b=booking_ids).rowcount
                        report['booking'] = report.get('booking', 0) + n
                        if reservation_ids:
                            n = run("DELETE FROM accommodations WHERE reservation_id IN :r", r=reservation_ids).rowcount
                            report['accommodations'] = report.get('accommodations', 0) + n
                    n = run("DELETE FROM includes WHERE itinerary_id IN :i", i=itin_ids).rowcount
                    if n:
                        report['includes'] = report.get('includes', 0) + n

            # 1) follow declared foreign keys (children first, users last)
            purge(conn, md, users, cond, frozenset(), report)

            # 2) tables with user-style columns but no declared foreign key
            for table in md.tables.values():
                if table.name == 'users':
                    continue
                for col in table.c:
                    if col.name in USER_COLUMNS and not col.foreign_keys:
                        res = conn.execute(table.delete().where(col.in_(targets)))
                        if res.rowcount:
                            report[f'{table.name}.{col.name}'] = report.get(f'{table.name}.{col.name}', 0) + res.rowcount

            print('\nRows deleted:')
            for name, count in report.items():
                print(f'  {name}: {count}')

            remaining = conn.execute(select(func.count()).select_from(users).where(pk.in_(targets))).scalar()
            assert remaining == 0, 'users still present'

            if args.apply:
                trans.commit()
                print('\nCommitted.')
            else:
                trans.rollback()
                print('\nDRY RUN - nothing was changed. Re-run with --apply to delete.')
        except Exception:
            trans.rollback()
            raise


if __name__ == '__main__':
    main()
