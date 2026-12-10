import { CalendarFeedPanel } from "@/features/calendar";
import { PageHeader } from "@/shared/ui/PageHeader";

export function CalendarSettings() {
  return (
    <>
      <PageHeader title="Calendar" />
      <CalendarFeedPanel />
    </>
  );
}
