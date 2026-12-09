"use client";
// Member pages' guard alone (E43-S05): a boundary of its own, so a member page doesn't ship the login forms
export { RequireAuth } from "@/features/auth";
