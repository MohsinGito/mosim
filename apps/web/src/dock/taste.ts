/** The Direction card a taste line from this area belongs on. */
export function cardForArea(area: string): string {
  switch (area) {
    case "ui":
      return "ui";
    case "feel":
      return "feel";
    case "audio":
      return "audio";
    default:
      return "look";
  }
}
