export const GITHUB_REPO_URL = "https://github.com/justnixx/WebDep";
export const GITHUB_RELEASES_URL = `${GITHUB_REPO_URL}/releases/latest`;
export const GITHUB_ISSUES_URL = `${GITHUB_REPO_URL}/issues`;
export const GUIDE_URL = `${GITHUB_REPO_URL}/blob/main/docs/GUIDE.md`;

/** The only command there is. Without a role the installer opens its menu, see `data/installer.ts`. */
export const INSTALL_COMMAND = "curl -fsSL https://raw.githubusercontent.com/justnixx/WebDep/main/install.sh | sudo bash";

/** What a deploy goes through, as the panel names it. */
export const DEPLOY_STAGES = ["pending", "fetching", "pulling", "installing", "building", "deploying", "health check"];

export const NAV_LINKS = [
  { id: "panel", label: "The panel" },
  { id: "isolation", label: "Isolation" },
  { id: "access", label: "Users" },
  { id: "sign-in", label: "Passkeys" },
  { id: "reach", label: "Network" },
  { id: "worldwide", label: "Servers" },
  { id: "install", label: "Install" },
];
