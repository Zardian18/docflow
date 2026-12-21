# docFlow employee manual

Lives in `apps/web/public/manual/` and is served as-is at `/manual/` (Cloudflare Pages copies `public/` into the build). It is a generated
page: screenshots recorded from a local copy of docFlow with the `seed:demo` data, captions, and a
small player script. It shows demo people and orders only.

- `index.html` and `manual.js`: the page. The script is a separate file because the site's
  Content-Security-Policy (`apps/web/vite.config.ts`) allows no inline scripts. The page uses the
  system font stack rather than Google Fonts for the same reason.
- `img/`: the screenshots the player steps through.

Lint and Prettier skip this folder. To refresh it, re-record the screens and replace these files.
