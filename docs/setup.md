# Setup & Deployment

## Local Development

1. Install dependencies:
   ```bash
   npm install
   ```
2. Set `GEMINI_API_KEY` in your environment.
3. Start the dev server:
   ```bash
   npm run dev
   ```

## Docker

Build and run with Docker Compose:

```bash
GEMINI_API_KEY=your_key docker compose -f docker/compose.yaml up --build
```

## Configuration

Default settings live in [`config/default.toml`](../config/default.toml).
