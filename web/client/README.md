The client boundaries of the features' pages: the frontend's pages are client components without `"use client"`
(the SPA doesn't need it), so they enter this app through a file here, and a page file under `app/` renders them.

One file per route, importing one module its feature's `pages.ts` re-exports (`@/features/<feature>/<Module>`; the
linter allows exactly those). A `"use client"` re-export can't be tree-shaken: a file exporting two pages ships both
to every route that imports either (E43-S03's size check). That includes guards: `require-auth.ts` stands alone
because it once sat next to the login pages, and every member page shipped the login form (E43-S05). Layouts get a
file of their own too (`club-layout.ts`), and a route file renders them inside `OutletProvider`
(`navigation/index.tsx`), so the layout's `<Outlet />` shows the page.

`root-page.tsx` picks `/`'s page per visit with `next/dynamic`, so each visit downloads only its own.
