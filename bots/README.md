# Bots

This folder contains standalone bot deployments.

Why this exists:

- You can run **multiple bots** independently.
- Each bot gets its own `.env` file (tokens do not mix with global `secrets.env`).
- Each bot has its own persistent `data/` folder.

## Structure

Each bot lives in its own folder:

- `bots/<bot-name>/docker-compose.yml`
- `bots/<bot-name>/.env.example`
- `bots/<bot-name>/README.md`
- `bots/<bot-name>/data/` (created at runtime)

## Running a bot

From inside a bot directory:

```bash
cp .env.example .env
# edit .env

docker compose up -d
```

## Updating a bot

```bash
docker compose pull
docker compose up -d
```

## Adding a new bot

1) Create a new folder: `bots/<name>`
2) Add `docker-compose.yml` using a container image for the bot
3) Add `.env.example` listing the required environment variables
4) Add `README.md` with usage instructions

