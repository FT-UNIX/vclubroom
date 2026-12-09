The client boundaries of the features' pages: the frontend's pages are client components without `"use client"`
(the SPA doesn't need it), so each feature's pages enter this app through one file here, and a page file under
`app/` renders them. One file per feature, so a route only loads its own feature's code.
