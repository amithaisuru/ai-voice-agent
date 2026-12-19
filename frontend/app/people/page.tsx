import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { PeopleManager } from "@/components/people/people-manager";
import { PERSON_SELECT, type Person } from "@/lib/people";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: "People · Voice Agent",
};

export default function PeoplePage() {
  return (
    <main className="flex flex-1 flex-col">
      <Suspense fallback={<p className="m-auto text-sm text-muted-foreground">Loading…</p>}>
        <PeopleList />
      </Suspense>
    </main>
  );
}

// Reads the session cookie, so it renders per request behind the Suspense boundary.
async function PeopleList() {
  // getClaims() checks token expiry with Date.now(); opt out of prerendering first.
  await connection();
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims) redirect("/login");

  const { data: people, error } = await supabase
    .from("people")
    .select(PERSON_SELECT)
    .order("created_at")
    .order("created_at", { referencedTable: "person_aliases" });
  if (error) throw new Error(`Could not load people: ${error.message}`);

  return <PeopleManager people={(people ?? []) as Person[]} />;
}
