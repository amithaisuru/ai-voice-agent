import { Suspense } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { VoiceAgent } from "@/components/voice/voice-agent";
import { createClient } from "@/lib/supabase/server";

export default function Home() {
  return (
    <main className="flex flex-1 flex-col">
      <Suspense fallback={<p className="m-auto text-sm text-muted-foreground">Loading…</p>}>
        <VoiceScreen />
      </Suspense>
    </main>
  );
}

// Reads the session cookie, so it renders per request behind the Suspense boundary.
async function VoiceScreen() {
  // getClaims() checks token expiry with Date.now(); opt out of prerendering first.
  await connection();
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims) redirect("/login");

  const { data: profile } = await supabase
    .from("profiles")
    .select("display_name")
    .eq("user_id", data.claims.sub)
    .maybeSingle();

  return <VoiceAgent displayName={profile?.display_name ?? "there"} />;
}
