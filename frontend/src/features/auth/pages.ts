// The auth feature's pages: only the router imports this file (lazily), so they load with their route (E21-S01-T2).
export { LoginPage } from "./LoginPage";
export { ForgotPasswordPage, ResetPasswordPage } from "./PasswordResetPages";
export { CantLogInPage } from "./CantLogInPage";
export { SignInLinkPage } from "./SignInLinkPage";
export { SecondFactorPage } from "./SecondFactorPage";
export { ConfirmEmailPage } from "./ConfirmEmailPage";
