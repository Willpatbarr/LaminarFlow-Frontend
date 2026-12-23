import { withToken, type ActivityEntry } from "@/sync";

import type { ActivityGroup } from "./group";

/*
┌─ activity ──────────────────────────────────────
│  one plain sentence per activity entry (LAM-114)
├─ out ───────────────────────────────────────────
│      Names                    how ids become names (each undefined when unknown)
│      describe(entry, names)   "Will moved this from To do to In progress"
*/
// Pure: the names arrive as functions so the sentence is testable and the screen
// decides where they come from (the local stores, the member list). The log keeps
// ids, not names, so a rename shows in old entries; an id nobody holds any more
// (a deleted label, say) is said as "one that was removed", not guessed at.
// A status change also carries the status names as they were at the time (LAM-137):
// those win, then the live name (rows from before names were stored), then "a deleted
// status". Sprint entries (LAM-204) carry the sprint's name as it was at the time and
// no live lookup is needed: the name is always stored.

export type Names = {
  /** The viewer's own account id: said as "You". */
  me: string;
  person(id: string): string | undefined;
  status(id: string): string | undefined;
  epic(id: string): string | undefined;
  label(id: string): string | undefined;
  milestone(id: string): string | undefined;
  aspectType(id: string): string | undefined;
  /** A document folder's name. Optional: a caller with no folders says "a folder". */
  folder?(id: string): string | undefined;
};

/** Who made the change, with the token it was made through (LFW-109): "You (via token CI agent)". */
export function actorName(entry: ActivityEntry, names: Names): string {
  return withToken(personName(entry, names), entry.via_token);
}

function personName(entry: ActivityEntry, names: Names): string {
  if (entry.actor_id === null) return "Someone";
  if (entry.actor_id === names.me && names.me !== "") return "You";
  return names.person(entry.actor_id) ?? "Someone";
}

/** A line for a group (LAM-224): several description edits read "edited ... (4×)"; anything else as one entry. */
export function describeGroup(group: ActivityGroup, names: Names): string {
  if (group.members.length < 2) return describe(group.entry, names);
  return `${actorName(group.entry, names)} edited the description (${group.members.length}×)`;
}

const quoted = (text: string | null) =>
  text === null || text === "" ? "" : ` "${text}"`;

export function describe(entry: ActivityEntry, names: Names): string {
  const who = actorName(entry, names);
  const thing = entry.entity_type === "ticket" ? "ticket" : "document";
  const before = entry.summary_before;
  const after = entry.summary_after;
  const lookup = (
    find: (id: string) => string | undefined,
    id: string | null,
    gone: string,
  ) => (id === null ? gone : (find(id) ?? gone));

  switch (entry.kind) {
    case "created":
      return `${who} created this ${thing}`;
    case "archived":
      return `${who} archived this ${thing}`;
    case "unarchived":
      return `${who} restored this ${thing}`;
    case "status_changed": {
      const status = (id: string | null, stored: string | null | undefined) =>
        stored ?? lookup(names.status, id, "a deleted status");
      const to = status(after, entry.name_after);
      return before === null
        ? `${who} set the status to ${to}`
        : `${who} moved this from ${status(before, entry.name_before)} to ${to}`;
    }
    case "assignee_changed":
      return after === null
        ? `${who} removed the assignee`
        : `${who} assigned this to ${after === names.me ? "you" : lookup(names.person, after, "someone")}`;
    case "parent_changed":
      return after === null
        ? `${who} took this out of its epic`
        : `${who} put this under the epic ${lookup(names.epic, after, "one that was removed")}`;
    case "label_added":
      return `${who} added the label ${lookup(names.label, after, "one that was removed")}`;
    case "label_removed":
      return `${who} removed the label ${lookup(names.label, before, "one that was removed")}`;
    case "sprint_added":
      return `${who} added this to sprint ${entry.name_after ?? "a deleted sprint"}`;
    case "sprint_removed":
      return `${who} removed this from sprint ${entry.name_before ?? "a deleted sprint"}`;
    case "aspect_type_changed":
      if (after === null) return `${who} made this a normal document`;
      return before === null
        ? `${who} made this an Aspect (${lookup(names.aspectType, after, "a type that was removed")})`
        : `${who} changed the aspect type to ${lookup(names.aspectType, after, "a type that was removed")}`;
    case "field_changed":
      switch (entry.field) {
        case "title": {
          // The old title is what someone needs to put it back (LFW-110).
          const from = quoted(before);
          return `${who} changed the title${from && ` from${from}`} to${quoted(after) || " nothing"}`;
        }
        case "description":
          return `${who} changed the description`;
        case "milestone":
          return after === null
            ? `${who} cleared the milestone`
            : `${who} set the milestone to ${lookup(names.milestone, after, "one that was removed")}`;
        case "fields":
          return `${who} changed some of this document's fields`;
        case "folder":
          return after === null
            ? `${who} moved this out of its folder`
            : `${who} moved this into the folder ${lookup((id) => names.folder?.(id), after, "one that was removed")}`;
        default:
          return `${who} changed this ${thing}`;
      }
    default:
      return `${who} changed this ${thing}`;
  }
}
