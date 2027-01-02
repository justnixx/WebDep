import type { ReactNode } from "react";
import { DEPLOY_STAGES } from "@/data/site";
import { Badge, Card, Dot, Icon, Title, clamp, dropIn, turn, type IconName, type ScreenProps } from "./kit";

/* The screens follow the panel on develop: the same words, order and colours, with made-up apps. Each one plays through as its part of the page is scrolled. */

interface App { name: string; server: string; tone: string; logo: string; line: string; lineIcon: IconName; cpu: number; memory: string; disk: string; facts: string; foot: string }

const SITES: App[] = [
  { name: "Payments API", server: "Mumbai", tone: "#5fbf4a", logo: "JS", line: "api.acme.example", lineIcon: "globe", cpu: 1.8, memory: "142 MB", disk: "318 MB", facts: "main · Port 3000", foot: "Started 14m ago" },
  { name: "Acme Storefront", server: "Frankfurt", tone: "#c9d1dc", logo: "N", line: "shop.acme.example", lineIcon: "globe", cpu: 3.7, memory: "286 MB", disk: "742 MB", facts: "main · Port 4000", foot: "Started 3h ago" },
  { name: "Marketing Docs", server: "Mumbai", tone: "#b06bff", logo: "V", line: "docs.acme.example", lineIcon: "globe", cpu: 0.2, memory: "64 MB", disk: "156 MB", facts: "main · Port 3001", foot: "Started 2d ago" },
  { name: "Team Wiki", server: "Mumbai", tone: "#5b9bff", logo: "PY", line: "wiki.acme.example", lineIcon: "globe", cpu: 0.9, memory: "118 MB", disk: "203 MB", facts: "main · Port 3004", foot: "Started 9d ago" },
  { name: "Booking", server: "Frankfurt", tone: "#35d3ee", logo: "GO", line: "book.acme.example", lineIcon: "globe", cpu: 1.1, memory: "38 MB", disk: "94 MB", facts: "main · Port 4010", foot: "Started 5d ago" },
  { name: "Status Page", server: "Mumbai", tone: "#d9a07a", logo: "RS", line: "status.acme.example", lineIcon: "globe", cpu: 0.1, memory: "12 MB", disk: "41 MB", facts: "main · Port 3010", foot: "Started 21d ago" },
];
const DATABASES: App[] = [
  { name: "acme-prod-db", server: "Mumbai", tone: "#6fa8dc", logo: "PG", line: "Used by Payments API", lineIcon: "box", cpu: 0.9, memory: "186 MB", disk: "2.26 GB", facts: "Port 5432 · This server only", foot: "Started 9d ago" },
  { name: "storefront-db", server: "Frankfurt", tone: "#35b5c9", logo: "MY", line: "Used by Acme Storefront", lineIcon: "box", cpu: 0.7, memory: "224 MB", disk: "860 MB", facts: "Port 4002 · This server only", foot: "Started 18d ago" },
  { name: "session-cache", server: "Mumbai", tone: "#ff6b5c", logo: "RD", line: "Used by Payments API", lineIcon: "box", cpu: 0.2, memory: "22 MB", disk: "14 MB", facts: "Port 3005 · This server only", foot: "Started 41d ago" },
];

/** `share` is how far the card has arrived: it drops in, then its meters fill. */
function AppCard({ app, share, seed }: { app: App; share: number; seed: number }) {
  const fill = clamp(share * 2 - 1);
  return (
    <div style={dropIn(clamp(share * 2))}>
    <Card tone={app.tone} className="p-4">
      <span className="absolute -top-2 right-1 font-display text-[6.5rem] leading-none opacity-15" style={{ color: app.tone }}>{app.logo}</span>
      <p className="flex items-center gap-2 font-display text-2xl leading-none tracking-wide uppercase"><Dot />{app.name}</p>
      <p className="mt-1 text-xs text-panel-muted">{app.server}</p>
      <p className="mt-3 flex items-center gap-2 text-sm font-semibold"><Icon name={app.lineIcon} className="size-4 text-panel-muted" />{app.line}</p>
      <div className="mt-3 grid grid-cols-3 gap-4">
        {[["CPU", `${(app.cpu * fill).toFixed(1)}%`, app.cpu * 9], ["Memory", app.memory, 14 + seed * 5], ["Disk", app.disk, 8 + seed * 4]].map(([label, value, part]) => (
          <div key={label as string}>
            <p className="text-xs text-panel-muted">{label}</p>
            <p className="font-display text-xl leading-tight tracking-wide">{value}</p>
            <i className="mt-1 block h-1 overflow-hidden rounded-full bg-white/8"><i className="block h-full rounded-full" style={{ width: `${Math.min(100, part as number) * fill}%`, background: app.tone }} /></i>
          </div>
        ))}
      </div>
      <p className="mt-3 text-xs text-panel-muted">{app.facts}</p>
      <div className="mt-3 flex items-center justify-between border-t border-white/8 pt-3 text-xs text-panel-muted">{app.foot}<span className="flex gap-3">{(["terminal", "folder", "user", "gear", "power"] as const).map((icon) => <Icon key={icon} name={icon} />)}</span></div>
    </Card>
    </div>
  );
}

export function WebsitesScreen({ p }: ScreenProps) {
  return (
    <>
      <Title eyebrow="Your websites and web apps" action="+ New Website">Websites</Title>
      <div className="grid gap-4 @min-[900px]:grid-cols-3">{SITES.map((app, i) => <AppCard key={app.name} app={app} share={turn(0.15 + p * 0.85, i, SITES.length)} seed={i} />)}</div>
    </>
  );
}

/** The header of an opened app, with its tabs. */
function AppPage({ tab, badge, children }: { tab: string; badge?: ReactNode; children: ReactNode }) {
  const tabs: [string, IconName][] = [["Overview", "gauge"], ["Deploys", "rocket"], ["Files", "folder"], ["Logs", "terminal"], ["Backups", "box"], ["Health", "check"], ["Access", "user"], ["Settings", "gear"]];
  return (
    <>
      <Card className="flex items-center justify-between bg-[linear-gradient(90deg,rgb(95_191_74/.2),transparent_55%)] px-5 py-3.5">
        <div>
          <p className="flex items-center gap-3 font-display text-3xl leading-none tracking-wide uppercase">Payments API {badge ?? <Badge>Online</Badge>}</p>
          <p className="mt-1.5 text-xs text-panel-muted">Node.js App · <span className="text-[#7fd0ec]">api.acme.example</span> · Mumbai</p>
        </div>
        <span className="flex items-center gap-4 text-panel-muted max-[1px]:hidden"><span className="grid size-10 place-items-center rounded-xl bg-panel-text text-panel"><Icon name="rocket" className="size-5" /></span><Icon name="restart" className="hidden size-5 @min-[900px]:block" /><Icon name="power" className="hidden size-5 @min-[900px]:block" /></span>
      </Card>
      <div className="mt-3 mb-4 flex gap-6 overflow-hidden border-b border-white/8">
        {tabs.map(([name, icon]) => <span key={name} className={`flex items-center gap-2 border-b-2 pb-2.5 text-sm font-semibold whitespace-nowrap ${name === tab ? "border-[#5fbf4a] text-white" : "border-transparent text-panel-muted"}`}><Icon name={icon} />{name}</span>)}
      </div>
      {children}
    </>
  );
}

const DEPLOY_LOG = [
  "Deployment #128 started by jonas",
  "Fetching origin/main from github.com/acme/payments-api",
  "Checked out a15d04e: faster refunds",
  "npm ci: added 214 packages",
  "npm run build: compiled in the sandbox",
  "Starting release a15d04e on port 3000",
  "Health check: the app answered",
  "Visitors moved to a15d04e. Old release kept for rollback",
];

export function DeployScreen({ p }: ScreenProps) {
  /** Stages passed, with the part of the current one. */
  const at = p * DEPLOY_STAGES.length;
  const done = Math.floor(at + 0.001);
  const live = done >= DEPLOY_STAGES.length;
  return (
    <AppPage tab="Deploys" badge={live ? <Badge>Online</Badge> : <span className="rounded-full border border-[#f2b04a]/40 bg-[#f2b04a]/15 px-2.5 py-1 text-xs font-semibold text-[#f2b04a]">Deploying</span>}>
      <Card className="p-5">
        <div className="flex items-center justify-between"><p className="font-display text-2xl tracking-wide uppercase">Pipeline stages</p><Badge good={live}>{live ? "Deployed (live)" : "Running"}</Badge></div>
        <ol className="mt-5 grid gap-x-1 gap-y-2.5 @min-[900px]:grid-cols-7">
          {DEPLOY_STAGES.map((stage, i) => {
            const passed = i < done;
            const now = i === done;
            return (
              <li key={stage} className="relative flex items-center gap-3 @min-[900px]:flex-col @min-[900px]:gap-2.5">
                {i ? <i className="absolute top-[17px] right-1/2 left-[-50%] -z-0 hidden h-[3px] overflow-hidden rounded-full bg-white/10 @min-[900px]:block"><i className="block h-full origin-left bg-[#3fce72]" style={{ transform: `scaleX(${clamp(at - i + 1)})` }} /></i> : null}
                <span className={`relative z-10 grid size-7 place-items-center rounded-full border-2 @min-[900px]:size-9 ${passed ? "border-[#3fce72] bg-[#1d4a30] text-[#8ff0b2]" : now ? "border-[#f2b04a] bg-[#4a3a1d] text-[#f2b04a]" : "border-white/15 bg-panel-card text-panel-muted"}`}>
                  {passed ? <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round"><path d="M5 13l4.5 4.5L19 7" /></svg> : now ? <i className="rounded-full bg-[#f2b04a]" style={{ width: 6 + clamp(at - i) * 10, height: 6 + clamp(at - i) * 10 }} /> : <i className="size-2 rounded-full bg-white/25" />}
                </span>
                <span className={`text-sm font-semibold capitalize ${passed || now ? "text-white" : "text-panel-muted"}`}>{stage}</span>
              </li>
            );
          })}
        </ol>
      </Card>
      <Card className="mt-4 hidden h-[17rem] bg-[#0b0c0e] p-5 font-mono text-sm leading-7 @min-[900px]:block">
        {DEPLOY_LOG.slice(0, done + 1).map((line, i) => <p key={line}><span className="mr-4 text-white/35">03:14:{String(7 + i * 4).padStart(2, "0")}</span><span className={i >= 6 ? "text-[#8ff0b2]" : "text-panel-text"}>{line}</span></p>)}
      </Card>
    </AppPage>
  );
}

const REQUESTS: [string, string][] = [
  ["GET /v1/payments/pay_8231 200 in 9 ms", ""], ["GET /healthz 200 in 1 ms", ""], ["POST /v1/webhooks 200 in 6 ms", ""], ["Payout batch done: 14 sent, 0 failed", "#8ff0b2"],
  ["POST /v1/payments 201 in 38 ms", ""], ["Slow query: 412 ms on refunds", "#f2b04a"], ["GET /v1/refunds 200 in 12 ms", ""], ["Card declined for pay_8240", "#ff8b8b"], ["Retry worked for pay_8240", "#8ff0b2"],
];

export function LogsScreen({ p }: ScreenProps) {
  const last = 3 + Math.round(p * 26);
  return (
    <AppPage tab="Logs">
      <Card>
        <div className="flex items-center gap-3 border-b border-white/8 p-3 text-sm"><span className="rounded-lg border border-white/10 bg-white/4 px-3 py-2">All levels</span><span className="flex-1 rounded-lg border border-white/10 bg-white/4 px-3 py-2 text-panel-muted">Search log lines</span><span className="flex items-center gap-2 font-semibold"><Icon name="download" /><span className="hidden @min-[900px]:inline">Download</span></span></div>
        <div className="flex h-[19.5rem] flex-col justify-end overflow-hidden bg-[#0b0c0e] px-4 py-3 font-mono text-[0.8rem] leading-[1.6rem] @min-[900px]:h-[25.5rem] @min-[900px]:text-sm @min-[900px]:leading-7">
          {Array.from({ length: Math.min(15, last + 1) }, (_, i) => Math.max(0, last - 14) + i).map((n) => {
            const [line, color] = REQUESTS[((n * 5) % 9 + 9) % 9];
            const at = 2394 + n * 11;
            return <p key={n} className="truncate" style={{ color: color || undefined }}><span className="mr-3 text-white/35">{[Math.floor(at / 3600), Math.floor(at / 60) % 60, at % 60].map((v) => String(v).padStart(2, "0")).join(":")}</span>{line}</p>;
          })}
        </div>
      </Card>
    </AppPage>
  );
}

const REACH = [["This server only", "The safe default"], ["Chosen addresses", "Your office, a colleague"], ["Everyone", "Open to the internet"]];

export function DatabasesScreen({ p }: ScreenProps) {
  // First the databases arrive, then access is tightened step by step, down to this server only.
  const picked = p < 0.66 ? 2 : p < 0.84 ? 1 : 0;
  return (
    <>
      <Title eyebrow="PostgreSQL, MySQL, MariaDB and Redis" action="+ New Database">Databases</Title>
      <div className="grid gap-4 @min-[900px]:grid-cols-3">{DATABASES.map((app, i) => <AppCard key={app.name} app={app} share={turn(clamp(0.1 + p * 1.7), i, DATABASES.length)} seed={i + 3} />)}</div>
      <div style={dropIn(clamp((p - 0.36) * 6))}>
      <Card className="mt-4 hidden p-5 @min-[900px]:block">
        <p className="font-display text-2xl tracking-wide uppercase">Who can reach acme-prod-db</p>
        <div className="mt-4 grid grid-cols-3 gap-4">
          {REACH.map(([name, hint], i) => (
            <div key={name} className={`rounded-xl border p-4 ${i === picked ? "border-[#45b8e0] bg-[#45b8e0]/12" : "border-white/10 bg-white/3"}`}>
              <p className="flex items-center gap-2.5 font-semibold"><i className={`grid size-4 place-items-center rounded-full border-2 ${i === picked ? "border-[#45b8e0]" : "border-white/30"}`}>{i === picked ? <i className="size-1.5 rounded-full bg-[#45b8e0]" /> : null}</i>{name}</p>
              <p className="mt-1 pl-6.5 text-sm text-panel-muted">{hint}</p>
            </div>
          ))}
        </div>
      </Card>
      </div>
    </>
  );
}

export function BackupsScreen({ p }: ScreenProps) {
  const share = Math.round(clamp(p / 0.8) * 100);
  /** The new backup is listed, then locked. */
  const listed = clamp((p - 0.8) / 0.1);
  const rows: [string, string, string, string][] = [["Scheduled backup", "#875 · by schedule", "2 Jan, 03:00", "new"], ["Scheduled backup", "#874 · by schedule", "1 Jan, 03:00", ""], ["Scheduled backup", "#873 · by schedule", "31 Dec, 03:00", ""], ["Scheduled backup", "#872 · by schedule", "30 Dec, 03:00", ""], ["Before the big update", "#871 · by admin", "14 Dec, 00:44", "locked"]];
  return (
    <AppPage tab="Backups">
      <Card>
        <div className="flex items-center justify-between border-b border-white/8 p-4"><div><p className="font-display text-2xl leading-none tracking-wide uppercase">Backups</p><p className="mt-1.5 text-sm text-panel-muted">Every day at 03:00, keeping the last 7</p></div><span className="rounded-lg bg-panel-text px-4 py-2.5 text-sm font-bold text-panel">Create backup</span></div>
        <div className="flex items-center gap-4 border-b border-white/8 bg-[#45b8e0]/8 px-4 py-3 text-sm font-semibold">
          <Icon name="box" className="size-5 text-[#45b8e0]" /><span className="whitespace-nowrap">{share < 100 ? "Backing up" : "Backup ready"}</span>
          <i className="block h-1.5 flex-1 overflow-hidden rounded-full bg-white/10"><i className="block h-full rounded-full bg-[#45b8e0]" style={{ width: `${share}%` }} /></i><span className="w-11 text-right">{share}%</span>
        </div>
        {rows.map(([name, by, at, locked], i) => (
          <div key={by} className="flex items-center gap-4 border-b border-white/6 px-4 py-3.5 last:border-0" style={i ? undefined : { ...dropIn(listed), marginTop: `${(listed - 1) * 4.2}rem` }}>
            <div className="min-w-0 flex-1"><p className="truncate font-semibold">{name}</p><p className="text-xs text-panel-muted">{by}</p></div>
            <span className="hidden @min-[900px]:block"><Badge>Complete</Badge></span>
            <span className="hidden w-32 text-sm text-panel-muted @min-[900px]:block">120.84 MB</span>
            <span className="w-28 text-right text-sm whitespace-nowrap text-panel-muted">{at}</span>
            <span className="flex gap-3.5 text-panel-muted"><Icon name="undo" className="size-4.5 text-[#f2b04a]" /><Icon name="download" className="hidden size-4.5 text-[#45b8e0] @min-[900px]:block" /><Icon name="lock" className={`size-4.5 ${locked === "locked" || (locked === "new" && p > 0.95) ? "text-[#f2b04a]" : "opacity-50"}`} /></span>
          </div>
        ))}
      </Card>
    </AppPage>
  );
}

const TARGETS: [string, string, string, string, number[]][] = [
  ["WebDep panel", "#45b8e0", "100%", "1 ms", []], ["Mumbai", "#ff8a3d", "100%", "< 1 ms", []], ["Frankfurt", "#ff8a3d", "99.93%", "118 ms", [7]],
  ["Payments API", "#5fbf4a", "100%", "7 ms", []], ["Acme Storefront", "#c9d1dc", "100%", "10 ms", []], ["Marketing Docs", "#b06bff", "99.72%", "13 ms", [19]],
];

export function UptimeScreen({ p }: ScreenProps) {
  return (
    <>
      <Title eyebrow="Everything is checked once a minute">Uptime</Title>
      <div className="grid gap-4 @min-[900px]:grid-cols-3">
        {TARGETS.map(([name, tone, day, ms, dips], i) => (
          <Card key={name} tone={tone} className="p-4">
            <p className="flex items-center gap-2 font-display text-2xl leading-none tracking-wide uppercase"><Dot />{name}</p>
            <p className="mt-1.5 text-xs text-panel-muted">Checked {12 + i * 2}s ago · {ms}</p>
            <p className="mt-3"><span className="font-display text-3xl tracking-wide">{day}</span> <span className="text-sm text-panel-muted">last 24 hours</span></p>
            <div className="mt-2 flex h-7 gap-[2px]">{Array.from({ length: 36 }, (_, slot) => <i key={slot} className={`flex-1 rounded-[2px] ${dips.includes(slot) ? "bg-[#f2b04a]" : "bg-[#57b97a]"}`} style={{ transform: `scaleY(${turn(p, slot + i * 3, 51, 4)})` }} />)}</div>
            <p className="mt-2.5 flex justify-between text-xs text-panel-muted"><span>7 days <b className="text-panel-text">{i === 2 ? "99.99%" : i === 5 ? "99.96%" : "100%"}</b></span><span>30 days <b className="text-panel-text">{i % 3 === 2 ? "99.99%" : "100%"}</b></span></p>
          </Card>
        ))}
      </div>
    </>
  );
}
