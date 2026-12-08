import { t } from "@/i18n";
import { LibraryPage } from "../LibraryPage";

export const metadata = { title: `${t("library.title")} — ${t("app.name")}`, robots: { index: false, follow: false } };

export default async function LibraryFolderPage({ params }: { params: Promise<{ folder: string }> }) {
  return <LibraryPage folderId={(await params).folder} />;
}
