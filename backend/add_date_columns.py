"""One-off migration: add start_date / end_date to the itinerary table.

Trip dates were never stored in the database, so they could not be shown or edited.
Safe to run more than once.

    python add_date_columns.py
"""
import os

from dotenv import load_dotenv
from sqlalchemy import create_engine, text

load_dotenv()
engine = create_engine(os.environ['DATABASE_URL'])

with engine.begin() as conn:
    conn.execute(text("ALTER TABLE itinerary ADD COLUMN IF NOT EXISTS start_date DATE"))
    conn.execute(text("ALTER TABLE itinerary ADD COLUMN IF NOT EXISTS end_date DATE"))
print("itinerary.start_date and itinerary.end_date are ready")
