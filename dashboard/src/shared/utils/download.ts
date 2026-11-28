export function downloadText(fileName: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "text/plain" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  // Revoked after the click has started the download: revoking at once can cancel it
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
