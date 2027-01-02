import { MOTION_ON, setMotion } from "@/lib/motion";
import { GITHUB_ISSUES_URL, GITHUB_RELEASES_URL, GITHUB_REPO_URL, GUIDE_URL } from "@/data/site";

const LINKS = [["GitHub", GITHUB_REPO_URL], ["Guide", GUIDE_URL], ["Releases", GITHUB_RELEASES_URL], ["Report a problem", GITHUB_ISSUES_URL]];

export default function Footer() {
  return (
    <footer className="bg-night text-white">
      <div className="mx-auto flex max-w-[88rem] flex-wrap items-center justify-between gap-x-10 gap-y-5 px-5 py-9 md:px-10">
        <p className="hand -rotate-1 text-3xl">Made with creativity, caffeine &amp; a little bit of chaos.</p>
        <nav aria-label="Project links">
          <ul className="flex flex-wrap gap-x-6">
            {LINKS.map(([label, href]) => <li key={label}><a href={href} className="link inline-block py-2">{label}</a></li>)}
            <li><button type="button" onClick={() => setMotion(!MOTION_ON)} className="link py-2">{MOTION_ON ? "Stop animations" : "Play animations"}</button></li>
          </ul>
        </nav>
      </div>
    </footer>
  );
}
