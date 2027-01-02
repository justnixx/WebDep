# Security Policy

## Supported Versions

Security fixes are released for the latest `4.x` release line:

| Version | Supported |
| :--- | :--- |
| `4.x` (latest on `main`) | Yes |
| Older | No |

---

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues,
discussions, or pull requests.**

To report a security issue privately:

1. Open a private advisory using GitHub Security Advisories:
   **https://github.com/justnixx/WebDep/security/advisories/new**
2. Include as much detail as possible:
   - Affected component (authentication, WebAuthn/TOTP, RBAC, secrets vault,
     PostgreSQL firewall automation, PTY shell/workspace, file manager, or Caddy routing)
   - WebDep version or commit SHA and host OS/architecture
   - Clear reproduction steps or proof of concept
   - Assessed impact and any suggested remediation

You should expect an initial acknowledgment within **72 hours**, followed by
status updates as the fix is verified and prepared for release.

---

## Security Architecture Notes

- **Password Storage**: Account passwords are hashed with Argon2id.
- **Bootstrap Credentials**: First launch auto-generates a random 20-character
  `ADMIN_PASSWORD` with restricted `.env` permissions (`0600` on Unix) rather
  than using a static default password.
- **Sessions, Cookies & CSP**: Authenticated sessions use `HttpOnly; SameSite=Strict`
  cookies (with `Secure` and `Strict-Transport-Security` enabled on HTTPS),
  per-session CSRF tokens, absolute expiry (`SESSION_TTL_S`), idle expiration
  (`SESSION_IDLE_TIMEOUT_S`), and response `Content-Security-Policy` headers.
- **Process Boundary Hygiene**: Spawned app and build commands scrub
  control-plane `.env` secrets, apply restrictive `umask`/`RLIMIT_CORE=0` on
  Linux, and confine file APIs canonically within app roots. Native processes
  still share host OS boundaries and are intended for trusted workloads unless
  additionally sandboxed by the host administrator.
- **Floods**: request heads must arrive within 15 seconds and bodies of requests without a
  session within 20 seconds and 64 KB (2 MB for webhooks). One address holds at most 128
  connections, and a quarter of all connections is kept for the proxy on the same machine.
  Password hashing runs apart from request handling, two at a time.
- **Wrong Passwords**: five within an hour block the address (an IPv6 /64), not the account, for
  10 minutes up to 24 hours, and then completely until an admin lifts it. So do 500 refused
  requests without a session within an hour. Blocks survive a restart. People who
  are signed in, signed webhooks and the server itself (SSH tunnel) are never blocked completely.
- **Client Addresses**: `X-Forwarded-For` counts only from a proxy on the same machine, and only
  the address that proxy added. `CF-Connecting-IP` counts only from Cloudflare's own addresses.
- **GitHub Webhooks**: HMAC-SHA256 signatures, one answer for every refusal, and each signed
  message is deployed once.
- **Secrets at Rest**: Environment variables, Git PATs, webhook secrets and TOTP secrets are
  encrypted with AES-256-GCM before storage in PostgreSQL.
- **Database Access Modes**: managed databases (PostgreSQL, MySQL / MariaDB,
  Redis / Valkey) default to host-managed local, IP/CIDR allowlist, or public
  firewall policies. Every database server runs in its own sandbox and sees
  only its own folder.

## Connections between computers

WebDep does not send or accept its own traffic unencrypted over a network, and there is no setting
that allows it:

- **Panel:** a request that came over plain HTTP from another computer gets an explanation instead
  of the panel, also when it came through a proxy that says so (`X-Forwarded-Proto`). Use HTTPS or
  an SSH tunnel. A proxy on another machine must send `X-Forwarded-Proto: https`.
- **Servers:** they join through an `https://` address. One that joined over `http://` with an older
  version moves to the WireGuard network or to HTTPS by itself once it is updated. Join it again to
  give it a new key, because the old one was sent unencrypted.
- **Moving apps and databases:** only over WireGuard. When that network is down, the move stops with
  a message and nothing is sent.
- **Databases that others can reach:** each gets its own certificate. PostgreSQL and MariaDB refuse
  connections from outside without TLS. Redis listens only on the server itself and the WireGuard
  network, and WebDep accepts TLS in front of it. Programs should check the certificate, which can
  be downloaded under **Show login**: encryption alone does not prove who answers.
- **Outgoing:** repositories need `https://` or SSH, and notification addresses need `https://`.

Not covered: what your own apps do, such as a website whose port you open to everyone, and visitors
of a website during a move, before its DNS points to the new server.
