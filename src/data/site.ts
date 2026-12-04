import {
  Activity,
  Archive,
  Boxes,
  Database,
  GitBranch,
  KeyRound,
  Network,
  PackageCheck,
  ShieldCheck,
  Users,
  Zap,
  type LucideIcon,
} from "lucide-react";

export const GITHUB_REPO_URL = "https://github.com/justnixx/WebDep";
export const GITHUB_RELEASES_URL = `${GITHUB_REPO_URL}/releases/latest`;

const LINUX_INSTALL = "curl -fsSL https://raw.githubusercontent.com/justnixx/WebDep/main/install.sh | sudo bash";

export const HERO_INSTALL = LINUX_INSTALL;

export interface Feature {
  icon: LucideIcon;
  title: string;
  text: string;
}

export const FEATURES: Feature[] = [
  {
    icon: GitBranch,
    title: "Git deploys",
    text: "Push-to-deploy from GitHub with live build stages, health checks, releases and one-click rollback.",
  },
  {
    icon: Boxes,
    title: "Websites & services",
    text: "Node, Python, Go, Rust, Java, PHP and static sites, plus always-on backend services and workers.",
  },
  {
    icon: Database,
    title: "Managed databases",
    text: "PostgreSQL, MySQL / MariaDB and Redis / Valkey in a few clicks, each with its own backups.",
  },
  {
    icon: PackageCheck,
    title: "Dependencies, kept current",
    text: "Every deploy, start and restart installs the newest versions your requirements allow. A Dependencies tab shows what is installed.",
  },
  {
    icon: KeyRound,
    title: "Private Git tokens",
    text: "Each user links their own GitHub token. Nobody else, admins included, can see or use it.",
  },
  {
    icon: ShieldCheck,
    title: "Sandboxed apps",
    text: "Every app runs in its own sandbox with CPU, memory and disk limits, and automatic HTTPS for its domains.",
  },
  {
    icon: Users,
    title: "Teams & audit log",
    text: "Passkeys, 2FA, per-app permissions for every user, and an audit log of who did what.",
  },
  {
    icon: Archive,
    title: "Backups",
    text: "Back up and restore any app or database, lock the ones you want to keep, and download them.",
  },
  {
    icon: Activity,
    title: "Uptime & telemetry",
    text: "An uptime page that checks everything every minute, plus live CPU, memory, disk and network per app.",
  },
];

export interface NodeFact {
  icon: LucideIcon;
  title: string;
  text: string;
}

export const NODE_FACTS: NodeFact[] = [
  {
    icon: Network,
    title: "One dashboard, many servers",
    text: "Add a VPS with one command from Nodes → Add Node. It enrolls with the dashboard and appears in the fleet within seconds.",
  },
  {
    icon: Network,
    title: "Full WireGuard mesh",
    text: "Every server is peered with every other server on a private 10.200.x.x network, so apps on one node reach databases on another securely.",
  },
  {
    icon: Zap,
    title: "Move apps between nodes",
    text: "Shift a running app to another VPS with a direct node-to-node transfer, health check and DNS cutover card.",
  },
  {
    icon: Boxes,
    title: "Per-node runtimes",
    text: "See which runtimes each server has and install Node.js, Python, Java, Go and more in one click.",
  },
];

export type InstallOs = "linux" | "windows";

export interface InstallPlatform {
  label: string;
  shell: string;
  /** One line: the installer then asks what this server is (the menu below). */
  command: string;
  /** Shown under the command: where to open the panel and find the first login. */
  after: { url: string; login: string };
}

/** The installer's own menu, in its order, so the page describes exactly what visitors will see. */
export const INSTALL_CHOICES = [
  { key: "1", label: "Core + Node", hint: "Dashboard and your apps on this server. Best for one VPS." },
  { key: "2", label: "Core only", hint: "Dashboard only, hosts no apps. For larger fleets." },
  { key: "3", label: "Node only", hint: "Joins an existing dashboard with the URL and token from Nodes → Add Node." },
];

export const INSTALL_PLATFORMS: Record<InstallOs, InstallPlatform> = {
  linux: {
    label: "Linux",
    shell: "Ubuntu, Debian, RHEL · x86_64 & arm64 · run as root or with sudo",
    command: `${LINUX_INSTALL}`,
    after: { url: "http://YOUR_SERVER_IP:4600", login: "/opt/webdep/.env" },
  },
  windows: {
    label: "Windows",
    shell: "PowerShell · no admin needed · starts automatically at logon",
    command: "irm https://raw.githubusercontent.com/justnixx/WebDep/main/install.ps1 | iex",
    after: { url: "http://localhost:4600", login: "%LOCALAPPDATA%\WebDep\.env" },
  },
};

export const STATS = [
  { value: "~20 MB", label: "RAM for the control plane" },
  { value: "1", label: "static binary, no Docker" },
  { value: "x86_64 · arm64", label: "Linux and Windows" },
];
