/**
 * The parting fixture's page: app-kit's `connect`, and its API's client left on `window` for
 * the test to call (the test builds this with vite into dist/).
 */
import { connect } from "@bb-box/app-kit/frontend";

const bb = await connect();
Object.assign(window, { parting: bb.api("test.bb.parting") });
document.body.textContent = "Ready.";
