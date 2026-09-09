import { AuthScreen } from "@/components/auth-screen";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/login")({ component: Login });

function Login() {
  return <AuthScreen />;
}
