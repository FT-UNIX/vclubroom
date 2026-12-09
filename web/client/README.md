The client boundaries of the features' pages: the frontend's pages are client components without `"use client"`
(the SPA doesn't need it), so they enter this app through a file here, and a page file under `app/` renders them.

Import one page module (`@/features/<feature>/<Name>Page`) rather than a feature's `pages.ts`: a `"use client"`
re-export can't be tree-shaken, so a barrel would ship the feature's other pages with this route (E43-S03's size
check). `root-page.tsx` picks `/`'s page per visit with `next/dynamic`, so each visit downloads only its own.
