"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { FunctionsHttpError } from "@supabase/supabase-js";
import { ArrowRight, AudioLines, Loader2, LockKeyhole } from "lucide-react";
import { Brand } from "@/components/app-nav";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PIN_LENGTH } from "@/lib/auth/username";
import { createClient } from "@/lib/supabase/client";

type PinLoginResponse = { access_token: string; refresh_token: string };

export function LoginForm() {
  const router = useRouter();
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function signIn(value: string) {
    if (value.length !== PIN_LENGTH || pending) return;
    setPending(true);
    setError(null);

    try {
      // The pin-login function finds the user by PIN and returns their session.
      const supabase = createClient();
      const { data, error } = await supabase.functions.invoke<PinLoginResponse>(
        "pin-login",
        {
          body: { pin: value },
        },
      );

      if (error || !data) {
        setError(await describeError(error));
        return;
      }

      const { error: sessionError } = await supabase.auth.setSession(data);
      if (sessionError) {
        setError("Could not sign in. Please try again.");
        return;
      }
      router.replace("/");
      router.refresh();
    } catch {
      setError("Could not sign in. Please try again.");
    } finally {
      setPending(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void signIn(pin);
  }

  return (
    <Card className="login-card relative w-full max-w-[420px] gap-0">
      <CardHeader className="px-0 pb-8">
        <div className="mb-10">
          <Brand />
        </div>
        <p className="eyebrow mb-3">A LITTLE SPACE FOR YOU</p>
        <CardTitle className="text-[32px] leading-tight font-medium tracking-[-0.045em]">
          A clearer mind.
          <br />
          <span className="text-blue-300">One conversation away.</span>
        </CardTitle>
        <CardDescription className="mt-4 text-sm leading-relaxed">
          Welcome back. Enter your {PIN_LENGTH}-digit PIN to settle in.
        </CardDescription>
      </CardHeader>
      <CardContent className="px-0">
        <form onSubmit={handleSubmit} className="flex flex-col gap-5">
          <div className="flex flex-col gap-2">
            <Label htmlFor="pin" className="mb-2 text-xs text-blue-100/80">
              Your personal PIN
            </Label>
            <Input
              id="pin"
              name="pin"
              type="text"
              maxLength={PIN_LENGTH}
              pattern={`[0-9]{${PIN_LENGTH}}`}
              inputMode="numeric"
              enterKeyHint="go"
              autoComplete="current-password"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              placeholder="Enter your PIN"
              value={pin}
              onChange={(event) => {
                const value = event.target.value
                  .replace(/[^0-9]/g, "")
                  .slice(0, PIN_LENGTH);
                setPin(value);
              }}
              disabled={pending}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "pin-error" : undefined}
              className="h-12 rounded-xl border-blue-200/15 bg-blue-200/3 px-4 text-center text-lg tracking-[0.35em] shadow-none placeholder:text-sm placeholder:tracking-normal md:text-lg"
            />
          </div>
          {error && (
            <p id="pin-error" role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <Button
            type="submit"
            size="lg"
            className="mt-1 h-12 gap-2 rounded-xl"
            disabled={pin.length !== PIN_LENGTH || pending}
          >
            {pending ? (
              <>
                <Loader2 className="size-4 animate-spin" /> Signing in…
              </>
            ) : (
              <>
                Step inside <ArrowRight className="size-4" />
              </>
            )}
          </Button>
          <p className="flex items-center justify-center gap-2 text-[11px] text-muted-foreground">
            <LockKeyhole className="size-3" /> Your own space, protected with
            your PIN.
          </p>
        </form>
        <div className="mt-9 flex items-center gap-3 border-t pt-6 text-xs text-muted-foreground">
          <AudioLines className="size-4 shrink-0 text-blue-400" />
          <p>
            Say what&apos;s on your mind.
            <br />
            <span className="text-blue-100/70">
              We&apos;ll make room for what matters.
            </span>
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

async function describeError(error: unknown): Promise<string> {
  if (!(error instanceof FunctionsHttpError))
    return "Could not reach the server. Check your connection.";
  const res = error.context as Response;
  if (res.status === 401) return "Invalid PIN.";
  if (res.status === 429) {
    const body = await res.json().catch(() => null);
    return body?.error ?? "Too many attempts. Try again later.";
  }
  return "Sign-in is unavailable right now. Please try again.";
}
