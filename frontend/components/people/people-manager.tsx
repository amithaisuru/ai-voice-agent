"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AudioLines, Mic, Trash2, UserPlus, Users, X } from "lucide-react";
import { AppNav, Brand } from "@/components/app-nav";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { MAX_ALIASES, MAX_PEOPLE, type Person } from "@/lib/people";
import { createClient } from "@/lib/supabase/client";
import { PersonDialog } from "./person-dialog";

export function PeopleManager({ people }: { people: Person[] }) {
  const router = useRouter();
  const [dialog, setDialog] = useState<{ open: boolean; person?: Person }>({
    open: false,
  });
  const [toDelete, setToDelete] = useState<Person | null>(null);
  const atLimit = people.length >= MAX_PEOPLE;

  const refresh = () => router.refresh();

  async function deletePerson(person: Person) {
    const { error } = await createClient()
      .from("people")
      .delete()
      .eq("id", person.id);
    if (error) toast.error("Couldn't remove this person.");
    else toast.success(`Removed ${person.display_name}`);
    setToDelete(null);
    refresh();
  }

  async function deleteAlias(aliasId: string) {
    const { error } = await createClient()
      .from("person_aliases")
      .delete()
      .eq("id", aliasId);
    if (error) toast.error("Couldn't remove this variation.");
    refresh();
  }

  return (
    <div className="app-shell flex-1">
      <header className="app-header">
        <Brand />
        <AppNav active="/people" />
        <Button
          variant="ghost"
          size="icon"
          className="size-11 rounded-full text-muted-foreground"
          asChild
        >
          <Link href="/">
            <AudioLines className="size-[18px]" />
            <span className="sr-only">Back to voice</span>
          </Link>
        </Button>
      </header>

      <div className="page-intro flex flex-wrap items-end justify-between gap-5">
        <div>
          <p className="eyebrow mb-3">FAMILIAR NAMES. BETTER CONVERSATIONS.</p>
          <h1>
            Your people<span className="text-blue-400">.</span>
          </h1>
          <p className="mt-3 max-w-md text-sm leading-relaxed text-muted-foreground">
            Help your assistant get to know the people in your world.
          </p>
        </div>
        <Button
          className="h-11 gap-2 rounded-xl px-4"
          onClick={() => setDialog({ open: true })}
          disabled={atLimit}
        >
          <UserPlus className="size-4" /> Add person
        </Button>
      </div>
      <p className="mb-5 text-xs text-muted-foreground">
        {people.length} of {MAX_PEOPLE} people added · Available from your next
        conversation
      </p>

      <div className="grid items-start gap-5 md:grid-cols-2">
        {people.length === 0 && (
          <Card className="surface-panel md:col-span-2">
            <CardContent className="flex flex-col items-center px-6 py-14 text-center">
              <span className="mb-5 flex size-14 items-center justify-center rounded-2xl border border-blue-300/10 bg-blue-400/5 text-blue-300">
                <Users className="size-6" strokeWidth={1.5} />
              </span>
              <h2 className="text-lg font-medium">
                The people behind your plans.
              </h2>
              <p className="mt-3 max-w-sm text-sm leading-relaxed text-muted-foreground">
                Add family, friends, or your team so your assistant knows
                exactly who you mean.
              </p>
              <Button
                variant="outline"
                className="mt-6 h-11 rounded-xl px-4"
                onClick={() => setDialog({ open: true })}
              >
                <UserPlus className="size-4" /> Add your first person
              </Button>
            </CardContent>
          </Card>
        )}

        {people.map((person) => (
          <Card key={person.id} className="surface-panel">
            <CardHeader className="flex flex-row items-start justify-between gap-2">
              <div className="flex flex-col gap-1">
                <CardTitle>{person.display_name}</CardTitle>
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Badge variant="secondary">
                    {person.relationship_type === "personal"
                      ? "Personal"
                      : "Professional"}
                  </Badge>
                  {person.relationship}
                </div>
              </div>
              <Button
                variant="ghost"
                size="icon"
                className="size-11 rounded-full text-muted-foreground hover:text-destructive"
                onClick={() => setToDelete(person)}
                aria-label={`Remove ${person.display_name}`}
              >
                <Trash2 />
              </Button>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <div className="flex flex-wrap gap-2">
                {person.person_aliases.length === 0 && (
                  <span className="text-sm text-muted-foreground">
                    No name variations yet.
                  </span>
                )}
                {person.person_aliases.map((a) => (
                  <Badge
                    key={a.id}
                    variant="outline"
                    className="h-7 gap-1 pr-1 text-sm"
                  >
                    {a.source === "voice" && (
                      <Mic className="size-3" aria-label="Recorded" />
                    )}
                    {a.alias}
                    <button
                      type="button"
                      onClick={() => deleteAlias(a.id)}
                      className="flex size-8 items-center justify-center rounded-full hover:bg-muted"
                      aria-label={`Remove ${a.alias}`}
                    >
                      <X className="size-3" />
                    </button>
                  </Badge>
                ))}
              </div>
              <Button
                variant="outline"
                size="sm"
                className="h-11 self-start rounded-xl px-3"
                onClick={() => setDialog({ open: true, person })}
                disabled={person.person_aliases.length >= MAX_ALIASES}
              >
                <Mic data-icon="inline-start" />
                Add how you say it
              </Button>
            </CardContent>
          </Card>
        ))}
      </div>

      <PersonDialog
        open={dialog.open}
        person={dialog.person}
        onOpenChange={(open) => setDialog((d) => ({ ...d, open }))}
        onSaved={refresh}
      />

      <AlertDialog
        open={toDelete !== null}
        onOpenChange={(open) => !open && setToDelete(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Remove {toDelete?.display_name}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Their name variations will be removed too.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => toDelete && deletePerson(toDelete)}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
