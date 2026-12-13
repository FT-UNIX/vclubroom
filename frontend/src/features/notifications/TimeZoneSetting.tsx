import { toast } from "sonner";
import { ApiError } from "@/shared/api/errors";
import { deviceTimeZone, LISBON } from "@/shared/lib/yourTime";
import { RadioFieldset, RadioOption } from "@/shared/ui/radio-group";
import { usePushSettings, useSaveTimeZone } from "./push";

/** "Europe/London" → "London", "America/Sao_Paulo" → "Sao Paulo". */
const placeOf = (zone: string) => (zone.split("/").pop() ?? zone).replace(/_/g, " ");

/**
 * #1325, TZ-1 (calendar.md, settings-map.md SM-1): Settings › Appearance and region › Time zone. Lisbon is the main time
 * everywhere; "My device's time zone" stores this device's zone so the event page, reminders, unlock and deadline times
 * add the local time in brackets. Lists and grids stay Lisbon. Saved for the account, as you choose.
 */
export function TimeZoneSetting() {
  const { data } = usePushSettings();
  const save = useSaveTimeZone();
  const stored = data?.timeZone ?? null;
  const device = deviceTimeZone();
  const value = stored && stored !== LISBON ? "device" : "lisbon";

  function change(next: string) {
    const zone = next === "device" ? device : null;
    save.mutate(zone, {
      onSuccess: () => toast("Saved."),
      onError: (error) => toast.error(error instanceof ApiError && error.problem?.errors?.some((e) => e.field === "timeZone")
        ? "Clubroom doesn't know your device's time zone. Times stay in Lisbon time."            // TO REVIEW
        : "Couldn't save. Try again."),
    });
  }

  return (
    <div className="max-w-xl space-y-2">
      <RadioFieldset legend="Time zone" name="time-zone" value={value} onValueChange={(next) => change(String(next))}>
        <RadioOption value="lisbon" label="Lisbon time" />
        <RadioOption value="device" label="My device's time zone"
                     description={device === LISBON ? undefined : `${placeOf(device)}. Events and reminders also show your time.`} />
      </RadioFieldset>
      {/* TO REVIEW: the help line, and the one for a stored zone this device is no longer in */}
      <p className="text-sm text-muted-foreground">Times are shown in Lisbon time everywhere.</p>
      {value === "device" && stored && stored !== device && (
        <p className="text-sm text-muted-foreground">
          Saved as {placeOf(stored)}. This device is in {placeOf(device)} now.{" "}
          <button type="button" className="font-semibold text-link underline-offset-4 hover:underline pointer-coarse:min-h-11"
                  onClick={() => change("device")}>Use {placeOf(device)}</button>
        </p>
      )}
    </div>
  );
}
