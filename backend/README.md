Python backend. Everything here is independent of any UI. Start from core/.

## Environment (uv)

```bash
cd backend
uv sync                 # create .venv and install from uv.lock
cp .env.example .env    # then fill in your own values; never commit .env
uv run pytest           # run tests
uv run ruff check .     # lint
uv add <package>        # add a dependency (updates pyproject.toml and uv.lock)
```

Python 3.12 (pinned in `.python-version`).
