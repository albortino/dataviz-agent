python3 -m venv .venv
source .venv/bin/activate
uvicorn src.main:app --host localhost --port 8000 --reload