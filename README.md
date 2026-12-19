# WebDep website

> **Branch `website`.** This branch holds only the project website and its live demo. The panel is on [`main`](../../tree/main) (stable) and [`develop`](../../tree/develop) (beta), and the iPhone app is on [`ios`](../../tree/ios). A push to this branch deploys the site to GitHub Pages; it never builds or releases the panel.

The public site for WebDep: what it is, how to install it, and a clickable demo of the panel that runs without a server.

## What is in it

| Path | What it is |
| :--- | :--- |
| `src/` | The site: React 19, TypeScript, Tailwind CSS 4 and Vite |
| `public/demo-panel/` | A copy of the panel's web interface with fake data, so visitors can try it |
| `public/` | Images, icons and other static files |
| `.github/workflows/pages.yml` | Builds the site and publishes it to GitHub Pages on every push to this branch |

## Run it on your computer

You need Node.js 20 or newer.

```bash
git clone --branch website https://github.com/justnixx/WebDep.git webdep-site
cd webdep-site
npm ci
npm run dev        # http://localhost:5173
```

| Command | What it does |
| :--- | :--- |
| `npm run dev` | Starts the site with live reload |
| `npm run build` | Checks the types and builds the site into `dist/` |
| `npm run preview` | Serves the built site so you can check it |

## Keeping the demo in step with the panel

`public/demo-panel/` is copied from the panel's `public/` folder on [`main`](../../tree/main) and then given fake data. When the panel's interface changes, copy the new files over and check the demo still works with no server behind it.

## Deploying

Push to `website`. The workflow builds the site and publishes it. Nothing else is needed. Pull requests to other branches do not touch the site.

## License

MIT, the same as the panel. See the license on [`main`](../../tree/main).
