import { defineFacet } from "@earendil-works/pi-roam/v1";
import "./gruvbox.css";

// Roam loads and removes the stylesheet with this facet. Its own Theme controls color-scheme.
export default defineFacet(() => undefined);
