export const composeFile = `services:
  ryot-db:
    image: postgres:18-alpine # PostgreSQL 15 or later is required
    restart: unless-stopped
    container_name: ryot-db
    volumes:
      - postgres_storage:/var/lib/postgresql
    environment:
      - TZ=Europe/Amsterdam
      - POSTGRES_DB=postgres
      - POSTGRES_USER=postgres
      - POSTGRES_PASSWORD=postgres

  ryot:
    image: ignisda/ryot:v11 # or ghcr.io/ignisda/ryot:v11
    pull_policy: always
    container_name: ryot
    restart: unless-stopped
    ports:
      - "8000:8000"
    environment:
      - TZ=Europe/Amsterdam
      - FRONTEND_URL=https://ryot.your-domain.com # REQUIRED: the exact address you open Ryot at, such as http://192.168.1.20:8000
      - DATABASE_URL=postgres://postgres:postgres@ryot-db:5432/postgres # REQUIRED
      - SERVER_ADMIN_ACCESS_TOKEN=replace-with-output-of-openssl-rand-hex-32 # REQUIRED
    volumes:
      - ryot_storage:/home/ryot/storage

volumes:
  ryot_storage:
  postgres_storage:
`;
