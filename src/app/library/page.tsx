import { t } from "@/i18n";
import { LibraryPage } from "./LibraryPage";

export const metadata = { title: `${t("library.title")} — ${t("app.name")}`, robots: { index: false, follow: false } };

export default function LibraryRoot() {
  return <LibraryPage folderId={null} />;
}
