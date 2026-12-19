/**
 * An installed application, as much as resolving "Discord" to a bundle id
 * needs. `service/watch/app-control.ts` supplies the real list.
 *
 * Pure: nothing here touches disk or the network.
 */

export interface InstalledAppRef {
  bundleId: string;
  name: string;
}
