// Keep in sync with the limits in supabase/migrations/*_people.sql.
export const MAX_PEOPLE = 5;
export const MAX_ALIASES = 10;

// How many times the user is asked to say the name.
export const NAME_TAKES = 3;

export type RelationshipType = "personal" | "professional";

export const RELATIONSHIPS: Record<RelationshipType, string[]> = {
  personal: [
    "Mother", "Father", "Husband", "Son", "Daughter", "Sister", "Brother",
    "Grandmother", "Grandfather", "Relative", "Friend", "Household staff",
  ],
  professional: [
    "Executive assistant", "Board member", "Director", "Direct report", "Colleague",
    "Business partner", "Client", "Investor", "Advisor", "Driver",
  ],
};

export const OTHER_RELATIONSHIP = "Other";

export type Person = {
  id: string;
  display_name: string;
  relationship_type: RelationshipType;
  relationship: string;
  person_aliases: { id: string; alias: string; source: "voice" | "typed" }[];
};

export const PERSON_SELECT =
  "id, display_name, relationship_type, relationship, person_aliases(id, alias, source)";
