/**
 * What the installer shows, word for word from `install.sh` and `start.sh` in the WebDep repository.
 * Long runs are shortened by leaving lines out, never by rewording them.
 */
export type Line =
  | { kind: "plain" | "say" | "good"; text: string }
  /** A question, and what is typed after it. An empty answer is the Enter key. */
  | { kind: "ask"; text: string; answer: string }
  /** A password: nothing shows while it is typed. */
  | { kind: "hidden"; text: string };

export const MENU_HEAD = ["  ===============================================", "            WebDep - Easy Installer", "  ==============================================="];

export const OPTIONS = [
  { key: "1", name: "Install Both", hint: "dashboard + host websites here (best for 1 VPS)" },
  { key: "2", name: "Install Core", hint: "dashboard only" },
  { key: "3", name: "Install Node", hint: "extra server joining an existing dashboard" },
  { key: "4", name: "Update", hint: "get the latest version" },
  { key: "5", name: "Status", hint: "show whether WebDep is running" },
  { key: "6", name: "Uninstall", hint: "choose what to remove" },
];

/** What follows after option 1 is picked. */
export const INSTALL_RUN: Line[] = [
  { kind: "plain", text: "  Panel address: a domain gives the panel HTTPS. Point its DNS A record at this server." },
  { kind: "ask", text: "  Panel address, e.g. panel.yourdomain.com (Enter to use the server's IP): ", answer: "panel.yourdomain.com" },
  { kind: "ask", text: "  Install folder [/opt/webdep]: ", answer: "" },
  { kind: "plain", text: "  Choose how you sign in to the panel." },
  { kind: "ask", text: "  Admin username [admin]: ", answer: "alex" },
  { kind: "hidden", text: "  Admin password, hidden while you type (Enter to generate one): " },
  { kind: "hidden", text: "  Type it again: " },
  { kind: "say", text: "Installing WebDep (both) into /opt/webdep from justnixx/WebDep@main" },
  { kind: "good", text: "[+] SHA-256 verified: 5d1f0c9a7be2..." },
  { kind: "good", text: "[+] Caddy is running on port 80." },
  { kind: "good", text: "[+] Web-Core & Web-Node are now running 24/7 via systemd!" },
  { kind: "say", text: "Installed in /opt/webdep." },
  { kind: "say", text: "Open the dashboard:  https://panel.yourdomain.com" },
  { kind: "say", text: "Sign in as 'alex' with the password you chose." },
];
