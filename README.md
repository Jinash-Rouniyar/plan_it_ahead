# Plan It Ahead - Full Stack Application

A full-stack trip-planning application built with a React (TypeScript + Vite) frontend, a Flask backend and a SQL database (PostgreSQL, or SQLite for local development). Styling is done with Tailwind CSS.

## Features

- **Authentication** - register, log in and log out. The logged-in user's name is shown in the navbar. Passwords are hashed with bcrypt, and the session lives in `sessionStorage`, so it ends when the browser is closed or the user clicks **Logout**.
- **Protected pages** - everything except Home, Login and Register requires a logged-in user. Visitors are redirected to `/login`, and the API rejects requests without a valid JWT.
- **Itinerary CRUD**
  - **Create** - `/itineraries/create` (search flights and create a trip), or add items from `/search`.
  - **Read** - `/itineraries` lists your trips and `/itineraries/:id` shows the details and budget.
  - **Update** - the **Edit** button opens the trip in edit mode: change the title and dates, rename items, change prices, remove flights/hotels/attractions or add your own, then **Save Changes**.
  - **Delete** - the trash button on each trip in `/itineraries` deletes it, after a confirmation.
- **Extras** - flight / hotel / attraction search, an AI itinerary generator, travel-companion matching and chat.

## Pages

| Route | Page | Login required |
|---|---|---|
| `/` | Home | No |
| `/login` | Login | No |
| `/register` | Register | No |
| `/search` | Search flights, hotels and attractions | Yes |
| `/itineraries/create` | Create an itinerary | Yes |
| `/itineraries` | My itineraries (list, edit, delete) | Yes |
| `/itineraries/:id` | Itinerary details and budget | Yes |
| `/ai` | AI itinerary planner | Yes |
| `/companions` | Companion matching | Yes |
| `/chat`, `/chat/:id` | Chat | Yes |

## Project Structure

```
plan_it_ahead/
├── frontend/          # React + TypeScript + Vite frontend
│   ├── src/          # Source code
│   ├── public/       # Static assets
│   └── package.json  # Frontend dependencies
├── backend/          # Flask Python backend
│   ├── app.py       # Main Flask application
│   └── requirements.txt  # Python dependencies
└── README.md        # This file
```

## Getting Started

### Prerequisites

- Node.js (v18 or higher)
- Python 3.8 or higher
- npm or yarn

### Frontend Setup

1. Navigate to the frontend directory:
```bash
cd frontend
```

2. Install dependencies:
```bash
npm install
```

3. Start the development server:
```bash
npm run dev
```

The frontend will be available at `http://localhost:5173` (default Vite port).

### Backend Setup

1. Navigate to the backend directory:
```bash
cd backend
```

2. Create a virtual environment:
```bash
python -m venv venv
```

3. Activate the virtual environment:
   - **Windows**: `venv\Scripts\activate`
   - **Linux/Mac**: `source venv/bin/activate`

4. Install dependencies:
```bash
pip install -r requirements.txt
```

5. Create a `.env` file (copy from `.env.example` if available):
```bash
# Create .env file with:
FLASK_DEBUG=True
PORT=5000
SECRET_KEY=your-secret-key-here
```

6. Run the Flask server:
```bash
python app.py
```

The backend API will be available at `http://localhost:5000`.

### Database setup

Trips store their dates in `itinerary.start_date` / `itinerary.end_date`. If your database was created before these columns existed, run the one-off migration once:

```bash
cd backend
python add_date_columns.py
```

To remove users together with their trips and everything attached to them (dry run by default): `python delete_users.py --ids 1 2 --apply`.

## Development

### Running Both Servers

You'll need to run both the frontend and backend servers simultaneously:

1. **Terminal 1** - Frontend:
```bash
cd frontend
npm run dev
```

2. **Terminal 2** - Backend:
```bash
cd backend
source venv/bin/activate  # or venv\Scripts\activate on Windows
python app.py
```

### API Endpoints

All endpoints except `/api/health`, `/api/test`, `/api/auth/register` and `/api/auth/login` require an `Authorization: Bearer <token>` header.

**General**
- `GET /api/health` - Health check endpoint
- `GET /api/test` - Test endpoint

**Auth**
- `POST /api/auth/register` - Create an account (password is hashed with bcrypt)
- `POST /api/auth/login` - Log in and receive a JWT. Legacy plaintext passwords are upgraded to bcrypt on first login.
- `GET /api/auth/me` - Current user

**Itineraries (CRUD)**
- `POST /api/itineraries` - Create an itinerary
- `POST /api/itineraries/create-from-flights` - Create an itinerary from trip dates
- `GET /api/itineraries` - List the current user's itineraries
- `GET /api/itineraries/<id>` - Read one itinerary
- `GET /api/itineraries/<id>/contents` - Read the trip's flights, hotels and attractions from the database
- `PUT /api/itineraries/<id>` - Update `title`, `start_date`, `end_date` (and cost / start time)
- `DELETE /api/itineraries/<id>` - Delete an itinerary
- `POST /api/itineraries/<id>/save` - Replace the trip's flights, hotels and attractions (stored in `booking`, `adds`, `comeswith`, `accommodations`, `has`, `attractions`, `includes`) and recalculate the budget
- `GET /api/itineraries/<id>/budget`, `GET /api/itineraries/<id>/time-slots`

**Other**
- `/api/search/*` - flights, hotels, attractions and airports
- `/api/ai/*` - AI itinerary generation and recommendations
- `/api/matching/*` - companion matching
- `/api/chat/*` - conversations and messages

## Building for Production

### Frontend

```bash
cd frontend
npm run build
```

The production build will be in `frontend/dist/`.

### Backend

Ensure your `.env` file has production settings:
- `FLASK_DEBUG=False`
- `SECRET_KEY` set to a secure random string

## Environment Variables

### Frontend
Create `frontend/.env` for frontend-specific environment variables (e.g., API URLs).

### Backend
Create `backend/.env` with:
- `FLASK_DEBUG` - Set to `False` in production
- `PORT` - Server port (default: 5000)
- `SECRET_KEY` - Secret key for Flask sessions
- `JWT_SECRET_KEY` - Secret used to sign login tokens (defaults to `SECRET_KEY`)
- `DATABASE_URL` - Database connection string (defaults to local SQLite `sqlite:///planit.db`)
- `OPENAI_API_KEY` - OpenAI key for the AI planner
- `OPENAI_MODEL` - OpenAI model used by the AI planner (defaults to `gpt-4`)
- `SERP_API_KEY` - SerpAPI key for flight search, TripAdvisor hotels/attractions and images
- `OPENTRIPMAP_API_KEY` - (optional) OpenTripMap fallback for attractions
- `AMADEUS_API_KEY` / `AMADEUS_API_SECRET` - (optional) Amadeus tours and activities

## License

This project is part of a web programming assignment.
