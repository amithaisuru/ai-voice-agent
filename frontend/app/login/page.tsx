import type { Metadata } from "next";
import { LoginForm } from "@/components/auth/login-form";

export const metadata: Metadata = {
  title: "Sign in · Voice Agent",
};

export default function LoginPage() {
  return (
    <main className="login-shell flex-1">
      <LoginForm />
    </main>
  );
}
