import { paymentsService } from "../../services/payments.service";
import { publishErrorMessage } from "../clipper/shared/clipper-social-publish-record.util";
import { openExternalUrl } from "../../shared/utils/open-external-url.util";
import { appToast } from "../../shared/utils/toast.service";

/** Opens Paddle billing in the browser: card, invoices and cancellation. */
export async function openCustomerPortal(): Promise<void> {
  try {
    const { url } = await paymentsService.createCustomerPortalSession();
    await openExternalUrl(url);
  } catch (error) {
    appToast.error("Could not open billing", publishErrorMessage(error, "Please try again."));
  }
}
