# mail-relay

The official Stoat API image compiles its email text in. Self-hosted instances get plain-text "whitelabel" emails, and the API ignores `templates/`.

This small SMTP server sits between the API and Resend:

1. The API sends its plain email to `mail-relay:2525`.
2. The relay reads the link inside the email to tell what kind it is: verify (`/login/verify/`), reset (`/login/reset/`) or deletion (`/delete/`).
3. It renders the matching file in `templates/` (`verify_email.html`, `password_reset.html`, `account_deletion.html`).
4. It sends the result through the Resend API.

Template placeholders: `{{ url }}`, `{{ logo_url }}`, `{{ app_url }}`, `{{ email }}`.

The relay also changes deletion links from `/delete/<token>` to `/login/delete/<token>`, which is the web app's route.

## Setup

`compose.override.yml`:

```yml
services:
  mail-relay:
    build:
      context: ./services/mail-relay
    restart: always
    env_file:
      - secrets.env            # RESEND_API_KEY, MAIL_RELAY_PASS
    environment:
      - MAIL_FROM=Gangio <noreply@your-domain>
      - APP_URL=https://your-domain
      - RELAY_USER=relay
      - TEMPLATES_DIR=/templates
    volumes:
      - ./templates:/templates:ro
```

`Revolt.toml`:

```toml
[api.smtp]
host = "mail-relay"
username = "relay"
password = "<MAIL_RELAY_PASS>"
from_address = "Gangio <noreply@your-domain>"
port = 2525
use_tls = false
```

The logo (`email-assets/gangio-logo.png`) must be reachable at `LOGO_URL`. The default is `${APP_URL}/email-assets/gangio-logo.png`. On the current server, the host nginx serves it.

The sender domain must be verified in Resend.
