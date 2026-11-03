import {
  createRootRoute,
  HeadContent,
  Outlet,
  Scripts,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import appCss from "../styles.css?url";
import { Nav } from "../components/nav";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "prq · Your review queue" },
      { name: "description", content: "Your GitHub and GitLab review queue, with local project history and contribution profiles." },
      // The board is dark and full-bleed; without this the mobile browser draws
      // its chrome in white directly above the canvas.
      { name: "theme-color", content: "#0d1117" },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      // The SVG is the real icon and the only one that scales. The `.ico` is the
      // fallback for browsers that will not take an SVG, and it is also what
      // gets requested at `/favicon.ico` whether or not it is declared, so it is
      // declared: an undeclared miss is a 404 on every page load.
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
      { rel: "icon", type: "image/x-icon", sizes: "16x16 32x32 48x48", href: "/favicon.ico" },
      // Squared off on purpose — iOS applies its own corner mask, and a tile
      // that arrives pre-rounded gets rounded twice.
      { rel: "apple-touch-icon", sizes: "180x180", href: "/apple-touch-icon.png" },
      { rel: "manifest", href: "/manifest.webmanifest" },
    ],
  }),
  component: () => (
    <Shell>
      <div className="flex h-dvh flex-col overflow-hidden">
        <a href="#page-content" className="skip-link">Skip to content</a>
        <Nav />
        <div id="page-content" tabIndex={-1} className="flex min-h-0 flex-1 flex-col">
          <Outlet />
        </div>
      </div>
    </Shell>
  ),
});

function Shell({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}
