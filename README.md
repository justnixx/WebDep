# WebDep website

> **Branch `website`.** This branch holds only the project website and its live demo. The panel is on [`main`](../../tree/main) (stable) and [`develop`](../../tree/develop) (beta), and the iPhone app is on [`ios`](../../tree/ios). A push to this branch never builds or releases the panel.

The public site for WebDep: what it is, how to install it, and a clickable demo of the panel that runs without a server.

## What is in it

| Path | What it is |
| :--- | :--- |
| `src/` | The site: React 19, TypeScript, Tailwind CSS 4, GSAP (scroll scenes), Motion (buttons, menu) and Vite |
| `src/sections/` | One file per section of the page |
| `src/data/installer.ts` | The words the install scene shows. They must match `install.sh` and `start.sh` |
| `docs/sketchbook-design.md` | Why the page looks and moves the way it does |
| `public/demo-panel/` | A copy of the panel's web interface with fake data, so visitors can try it |
| `public/` | Images, icons and other static files |
| `.github/workflows/pages.yml` | Publishes the site to GitHub Pages, only when started by hand |

## Run it on your computer

You need Node.js 22 or newer.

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

The site runs on a WebDep panel. Create a website there from this repository with the branch `website`; the panel fills in the rest:

| Setting | Value |
| :--- | :--- |
| Install | `npm ci` |
| Build | `npm run build` |
| Start | `npx vite preview --port {{PORT}} --host 127.0.0.1` |

Turn on "Deploy on every push" in the app's settings to publish each push. To use GitHub Pages instead, start the workflow by hand under Actions.

## License

MIT, the same as the panel. See [LICENSE](LICENSE).
