/**
 * Giorgi, 3 Dec (thread 86627): „forget all the earlier conversation, do not
 * check what you said before, start over… I want an interior designer for a
 * private house in Tbilisi." Twice. Both times the goal tool found his goal of
 * 25 November under a like title, refused to open a new one, and the answer
 * carried on the old plan's route.
 *
 * Misho, 3 Dec: „start over" opens a new goal. An owner who says, in their own
 * line, to forget the earlier talk or to begin again is asking for a separate
 * goal, as if they had answered the tool's refusal with „it is a different need".
 */
const START_OVER_RE =
  /დაივიწყე|თავიდან\s+დაიწყე|დაიწყე\s+თავიდან|თავიდან\s+დავიწყოთ|დავიწყოთ\s+თავიდან|ახლიდან\s+დაიწყე|\bstart\s+(?:over|again|from\s+scratch)\b|\bfrom\s+scratch\b|\bforget\s+(?:everything|all|the\s+(?:old|earlier|previous))\b|начн[иё]\s+заново|забудь/iu;

/** Pure: whether the owner's own line asks to forget the earlier talk and begin again. */
export function ownerStartsOver(line: string): boolean {
  return START_OVER_RE.test(line);
}
