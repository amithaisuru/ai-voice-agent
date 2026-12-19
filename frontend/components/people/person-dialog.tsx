"use client";

import { useState, type FormEvent } from "react";
import { FunctionsHttpError, type PostgrestError } from "@supabase/supabase-js";
import { Loader2, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  MAX_ALIASES,
  OTHER_RELATIONSHIP,
  RELATIONSHIPS,
  type Person,
  type RelationshipType,
} from "@/lib/people";
import { createClient } from "@/lib/supabase/client";
import { NameRecorder } from "./name-recorder";

type Step = "details" | "record" | "confirm";

type Candidate = {
  alias: string;
  source: "voice" | "typed";
  selected: boolean;
};

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** When set, adds name variations to this person instead of creating a new one. */
  person?: Person;
  onSaved: () => void;
};

export function PersonDialog({ open, onOpenChange, person, onSaved }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-2xl sm:max-w-md">
        {/* Remount on each open so every visit starts from a clean form. */}
        {open && (
          <PersonFlow
            person={person}
            onDone={() => onOpenChange(false)}
            onSaved={onSaved}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function PersonFlow({
  person,
  onDone,
  onSaved,
}: {
  person?: Person;
  onDone: () => void;
  onSaved: () => void;
}) {
  const [step, setStep] = useState<Step>(person ? "record" : "details");
  const [name, setName] = useState(person?.display_name ?? "");
  const [type, setType] = useState<RelationshipType>(
    person?.relationship_type ?? "personal",
  );
  const [relationship, setRelationship] = useState("");
  const [otherRelationship, setOtherRelationship] = useState("");
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);

  const existing = new Set(
    person?.person_aliases.map((a) => a.alias.toLowerCase()) ?? [],
  );
  const finalRelationship =
    relationship === OTHER_RELATIONSHIP
      ? otherRelationship.trim()
      : relationship;
  const detailsValid = name.trim().length > 0 && finalRelationship.length > 0;
  const selected = candidates.filter((c) => c.selected);

  function addCandidates(aliases: string[], source: Candidate["source"]) {
    setCandidates((prev) => {
      const next = [...prev];
      for (const alias of aliases) {
        const clean = alias.trim();
        const key = clean.toLowerCase();
        if (
          !clean ||
          existing.has(key) ||
          next.some((c) => c.alias.toLowerCase() === key)
        )
          continue;
        next.push({ alias: clean, source, selected: true });
      }
      return next;
    });
  }

  async function handleRecorded(takes: Blob[]) {
    setBusy(true);
    try {
      const candidates = await transcribeTakes(name.trim(), takes);
      addCandidates(candidates, "voice");
      setStep("confirm");
    } catch (err) {
      console.error(err);
      toast.error(
        "Couldn't understand the recordings. Try again, or type the name.",
      );
    } finally {
      setBusy(false);
    }
  }

  function addTyped(event: FormEvent) {
    event.preventDefault();
    addCandidates([typed], "typed");
    setTyped("");
  }

  async function save() {
    setBusy(true);
    const supabase = createClient();
    try {
      let personId = person?.id;
      if (!personId) {
        const { data, error } = await supabase
          .from("people")
          .insert({
            display_name: name.trim(),
            relationship_type: type,
            relationship: finalRelationship,
          })
          .select("id")
          .single();
        if (error) throw error;
        personId = data.id as string;
      }

      if (selected.length > 0) {
        const { error } = await supabase
          .from("person_aliases")
          .insert(
            selected.map((c) => ({
              person_id: personId,
              alias: c.alias,
              source: c.source,
            })),
          );
        if (error) {
          // Don't leave a new person behind without the name forms the user confirmed.
          if (!person)
            await supabase.from("people").delete().eq("id", personId);
          throw error;
        }
      }

      toast.success(
        person ? `Updated ${person.display_name}` : `Added ${name.trim()}`,
      );
      onSaved();
      onDone();
    } catch (err) {
      toast.error(describeSaveError(err as PostgrestError));
    } finally {
      setBusy(false);
    }
  }

  if (step === "details") {
    return (
      <>
        <DialogHeader>
          <DialogTitle>Add a person</DialogTitle>
          <DialogDescription>
            Tell the assistant who this is. Next you&apos;ll say their name.
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (detailsValid) setStep("record");
          }}
        >
          <div className="flex flex-col gap-2">
            <Label htmlFor="person-name">Name</Label>
            <Input
              id="person-name"
              placeholder="e.g. Amma or Kasun Perera"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={80}
              autoFocus
            />
          </div>

          <div className="flex flex-col gap-2">
            <Label>Relationship type</Label>
            <RadioGroup
              value={type}
              onValueChange={(v) => {
                setType(v as RelationshipType);
                setRelationship("");
              }}
              className="grid grid-cols-2 gap-2"
            >
              {(["personal", "professional"] as const).map((t) => (
                <Label
                  key={t}
                  htmlFor={`type-${t}`}
                  className="flex cursor-pointer items-center gap-2 rounded-lg border p-3 font-normal has-data-[state=checked]:border-primary"
                >
                  <RadioGroupItem id={`type-${t}`} value={t} />
                  {t === "personal" ? "Personal" : "Professional"}
                </Label>
              ))}
            </RadioGroup>
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="relationship">Relationship</Label>
            <Select value={relationship} onValueChange={setRelationship}>
              <SelectTrigger id="relationship" className="w-full">
                <SelectValue placeholder="Select…" />
              </SelectTrigger>
              <SelectContent>
                {[...RELATIONSHIPS[type], OTHER_RELATIONSHIP].map((r) => (
                  <SelectItem key={r} value={r}>
                    {r}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {relationship === OTHER_RELATIONSHIP && (
              <Input
                placeholder="Describe the relationship"
                value={otherRelationship}
                onChange={(e) => setOtherRelationship(e.target.value)}
                maxLength={60}
              />
            )}
          </div>

          <DialogFooter>
            <Button type="submit" disabled={!detailsValid}>
              Next: say the name
            </Button>
          </DialogFooter>
        </form>
      </>
    );
  }

  if (step === "record") {
    return (
      <>
        <DialogHeader>
          <DialogTitle>How do you say it?</DialogTitle>
          <DialogDescription>
            This helps the assistant recognise the name when you speak.
          </DialogDescription>
        </DialogHeader>
        {busy ? (
          <p className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            Listening back…
          </p>
        ) : (
          <NameRecorder name={name.trim()} onComplete={handleRecorded} />
        )}
        <DialogFooter>
          {!person && (
            <Button
              variant="ghost"
              onClick={() => setStep("details")}
              disabled={busy}
            >
              Back
            </Button>
          )}
          <Button
            variant="outline"
            onClick={() => setStep("confirm")}
            disabled={busy}
          >
            Type it instead
          </Button>
        </DialogFooter>
      </>
    );
  }

  const remainingSlots = MAX_ALIASES - existing.size;
  return (
    <>
      <DialogHeader>
        <DialogTitle>Check the spellings</DialogTitle>
        <DialogDescription>
          Keep the versions that match how you say{" "}
          <span className="font-medium">{name.trim()}</span>. Tap to toggle.
        </DialogDescription>
      </DialogHeader>

      <div className="flex min-h-10 flex-wrap gap-2">
        {candidates.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No variations yet. Add one below.
          </p>
        )}
        {candidates.map((c) => (
          <button
            key={c.alias}
            type="button"
            onClick={() =>
              setCandidates((prev) =>
                prev.map((p) =>
                  p.alias === c.alias ? { ...p, selected: !p.selected } : p,
                ),
              )
            }
            aria-pressed={c.selected}
          >
            <Badge
              variant={c.selected ? "default" : "outline"}
              className="h-7 gap-1 px-3 text-sm"
            >
              {c.alias}
              {!c.selected && <X className="size-3" />}
            </Badge>
          </button>
        ))}
      </div>

      <form onSubmit={addTyped} className="flex gap-2">
        <Input
          placeholder="Add another way you say it"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          maxLength={60}
          aria-label="Add another way you say it"
        />
        <Button type="submit" variant="outline" disabled={!typed.trim()}>
          <Plus data-icon="inline-start" />
          Add
        </Button>
      </form>

      {selected.length > remainingSlots && (
        <p className="text-sm text-destructive">
          Keep at most {remainingSlots} variations for this person.
        </p>
      )}

      <DialogFooter>
        <Button
          variant="ghost"
          onClick={() => setStep("record")}
          disabled={busy}
        >
          Record again
        </Button>
        <Button
          onClick={save}
          disabled={
            busy ||
            selected.length > remainingSlots ||
            (person !== undefined && selected.length === 0)
          }
        >
          {busy && (
            <Loader2 data-icon="inline-start" className="animate-spin" />
          )}
          Save
        </Button>
      </DialogFooter>
    </>
  );
}

async function transcribeTakes(name: string, takes: Blob[]): Promise<string[]> {
  const form = new FormData();
  form.append("name", name);
  takes.forEach((blob, i) => form.append("clip", blob, `take-${i + 1}`));

  const { data, error } = await createClient().functions.invoke<{
    candidates: string[];
  }>("enroll-alias", {
    body: form,
  });
  if (error) {
    const detail =
      error instanceof FunctionsHttpError
        ? await (error.context as Response).text()
        : error.message;
    throw new Error(`enroll-alias failed: ${detail}`);
  }
  return data?.candidates ?? [];
}

function describeSaveError(error: PostgrestError): string {
  if (error?.code === "23505")
    return "Someone with this name or variation already exists.";
  if (error?.code === "23514" && error.message.startsWith("You can add up to"))
    return error.message;
  if (error?.code === "23514" && error.message.startsWith("A person can have"))
    return error.message;
  return "Couldn't save. Please try again.";
}
