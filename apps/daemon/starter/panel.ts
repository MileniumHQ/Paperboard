import { PaperButton, PaperEmptyState, PaperIcon, PaperInput, PaperList, PaperListItem, PaperPage, PaperPageHeader } from "./components";
import { run, stored } from "./paperboard";

// What the panel knows. It's the same in every window, and `stored` keeps it.
const notes = stored<{ id: string; text: string }[]>("notes", []);

function add(text: string) {
    if (!text.trim()) throw new Error("Write something first");
    notes.value.push({ id: crypto.randomUUID(), text: text.trim() });
    notes.save();
}

function remove(id: string) {
    notes.value = notes.value.filter((note) => note.id !== id);
    notes.save();
}

// It's called again after every handler, and Paperboard draws what's different
run({
    view: () =>
        PaperPage({
            children: [
                PaperPageHeader({ icon: "edit_note", title: "{{name}}", subtitle: notes.value.length === 1 ? "1 note" : `${notes.value.length} notes` }),
                PaperInput({ key: "new", label: "New note", placeholder: "Text", fullWidth: true, clears: true, onSubmit: add }),
                notes.value.length
                    ? PaperList({
                          key: "notes",
                          standalone: true,
                          children: notes.value.map((note) =>
                              PaperListItem({
                                  value: note.id,
                                  icon: "notes",
                                  title: note.text,
                                  actions: [
                                      PaperButton({ icon: true, variant: "text", title: "Delete", onClick: () => remove(note.id), children: [PaperIcon({ symbol: "delete" })] }),
                                  ],
                              }),
                          ),
                      })
                    : PaperEmptyState({ icon: "edit_note", title: "No notes yet", description: "Write one above and press Enter." }),
            ],
        }),
});
