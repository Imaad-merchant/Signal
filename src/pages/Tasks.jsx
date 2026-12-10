import React, { useState, useRef, useEffect, useCallback, useMemo, lazy, Suspense } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Plus, Search, ArrowLeft, Loader2, Folder, History, StickyNote, ChevronDown, ChevronUp, PanelLeftClose, PanelLeftOpen, Trash2, RotateCcw, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AnimatePresence } from "framer-motion";
import TaskCard from "../components/tasks/TaskCard";
import AddTaskDialog from "../components/tasks/AddTaskDialog";
import NotionSidebar from "../components/tasks/NotionSidebar";
import DocsHome from "../components/tasks/DocsHome";
import MemoriesView from "../components/tasks/MemoriesView";
// Lazy-loaded: the whiteboard (+ dompurify/html2canvas) is large and only needed
// when a whiteboard page is opened, so it stays out of the initial bundle.
const Whiteboard = lazy(() => import("../components/tasks/Whiteboard"));
import NotionPageView from "../components/tasks/NotionPageView";
import DocumentView from "../components/tasks/DocumentView";
import { handleTextareaTab } from "../components/tasks/tabInTextarea";
import { saveFailMessage } from "../components/tasks/pageStorage";
import DashboardView from "../components/tasks/DashboardView";
import TemplatePicker from "../components/tasks/TemplatePicker";
import { ICON_MAP } from "../components/tasks/NotionSidebar";
import { useNavigate } from "react-router-dom";
import { createPageUrl } from "@/utils";
import DOMPurify from "dompurify";
import PageSwitcher from "../components/PageSwitcher";
import { format, isToday, parseISO } from "date-fns";
import { useIsMobile } from "../components/useIsMobile";

const PULL_THRESHOLD = 70;

// "Recently deleted" view — lists soft-deleted page subtrees with Restore /
// Delete-forever. Items auto-purge after 30 days (handled in the parent).
function TrashView({ pages, onRestore, onPurge }) {
  const fmt = (iso) => {
    if (!iso) return "";
    const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
    if (days <= 0) return "today";
    if (days === 1) return "yesterday";
    return `${days}d ago`;
  };
  return (
    <div className="flex-1 overflow-y-auto">
      <div className="max-w-2xl mx-auto px-4 py-6">
        <div className="flex items-center gap-2 mb-1">
          <Trash2 className="h-4 w-4 text-gray-400" />
          <h1 className="text-lg font-medium text-gray-100">Recently deleted</h1>
        </div>
        <p className="text-xs text-gray-500 mb-5">
          Deleted pages are kept here for 30 days, then permanently removed.
        </p>
        {pages.length === 0 ? (
          <div className="text-center py-16 text-gray-600 text-sm">
            <Trash2 className="h-8 w-8 mx-auto mb-3 opacity-30" />
            Nothing here. Deleted pages will show up in this list.
          </div>
        ) : (
          <div className="space-y-1.5">
            {pages.map((p) => {
              const iconCfg = ICON_MAP[p.icon] || ICON_MAP.file;
              const Icon = iconCfg.icon;
              return (
                <div
                  key={p.id}
                  className="group flex items-center gap-2.5 px-3 py-2 rounded-lg bg-white/[0.02] border border-white/[0.05] hover:bg-white/[0.04]"
                >
                  <Icon className={`h-4 w-4 shrink-0 ${iconCfg.color}`} />
                  <span className="flex-1 truncate text-[13.5px] text-gray-200">{p.title || "Untitled"}</span>
                  <span className="text-[11px] text-gray-600 shrink-0">{fmt(p.deleted_at)}</span>
                  <button
                    onClick={() => onRestore(p)}
                    className="flex items-center gap-1 px-2 py-1 rounded-md text-[11.5px] text-blue-300 bg-blue-500/10 hover:bg-blue-500/20 transition-colors"
                    title="Restore"
                  >
                    <RotateCcw className="h-3 w-3" /> Restore
                  </button>
                  <button
                    onClick={() => onPurge(p)}
                    className="flex items-center gap-1 px-2 py-1 rounded-md text-[11.5px] text-rose-400 hover:bg-rose-500/15 transition-colors"
                    title="Delete forever"
                  >
                    <Trash2 className="h-3 w-3" /> Delete
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export default function Tasks() {
  const [showAdd, setShowAdd] = useState(false);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [priorityFilter, setPriorityFilter] = useState("all");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [folderFilter, setFolderFilter] = useState("all");
  const [showPastTasks, setShowPastTasks] = useState(false);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const scrollRef = useRef(null);
  const todayRef = useRef(null);
  const [pullY, setPullY] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const touchStartY = useRef(null);

  // Notepad (stored in localStorage for simplicity and speed)
  const [notepadOpen, setNotepadOpen] = useState(() => localStorage.getItem("pulse_notepad_open") === "true");
  const [notepadText, setNotepadText] = useState(() => localStorage.getItem("pulse_notepad_text") || "");
  const [notepadSaved, setNotepadSaved] = useState(false);
  const notepadDebounce = useRef(null);

  const handleNotepadChange = (e) => {
    const text = e.target.value;
    setNotepadText(text);
    setNotepadSaved(false);
    if (notepadDebounce.current) clearTimeout(notepadDebounce.current);
    notepadDebounce.current = setTimeout(() => {
      localStorage.setItem("pulse_notepad_text", text);
      setNotepadSaved(true);
      setTimeout(() => setNotepadSaved(false), 2000);
    }, 500);
  };

  const toggleNotepad = () => {
    const next = !notepadOpen;
    setNotepadOpen(next);
    localStorage.setItem("pulse_notepad_open", String(next));
  };

  const [categoryFolders, setCategoryFolders] = useState(() => {
    try { const s = localStorage.getItem("pulse_category_folders"); return s ? JSON.parse(s) : []; } catch { return []; }
  });
  useEffect(() => {
    const handler = () => {
      try { const s = localStorage.getItem("pulse_category_folders"); setCategoryFolders(s ? JSON.parse(s) : []); } catch {}
    };
    window.addEventListener("focus", handler);
    return () => window.removeEventListener("focus", handler);
  }, []);

  useEffect(() => {
    const handler = (e) => {
      if (e.detail?.page === "Tasks") {
        scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
        setSearch("");
        setStatusFilter("all");
        setPriorityFilter("all");
        setCategoryFilter("all");
      }
    };
    window.addEventListener("tab-reset", handler);
    return () => window.removeEventListener("tab-reset", handler);
  }, []);

  const handleTouchStart = (e) => {
    if (scrollRef.current?.scrollTop === 0) touchStartY.current = e.touches[0].clientY;
  };
  const handleTouchMove = (e) => {
    if (touchStartY.current === null || refreshing) return;
    const delta = e.touches[0].clientY - touchStartY.current;
    if (delta > 0) setPullY(Math.min(delta * 0.45, PULL_THRESHOLD + 20));
  };
  const handleTouchEnd = async () => {
    if (pullY >= PULL_THRESHOLD && !refreshing) {
      setRefreshing(true);
      setPullY(PULL_THRESHOLD);
      await queryClient.invalidateQueries({ queryKey: ["tasks"] });
      setRefreshing(false);
    }
    setPullY(0);
    touchStartY.current = null;
  };

  const { data: user } = useQuery({
    queryKey: ["me"],
    queryFn: () => base44.auth.me(),
  });

  const { data: tasks = [], isLoading } = useQuery({
    queryKey: ["tasks", user?.email],
    queryFn: () => base44.entities.Task.filter({ created_by: user.email }, "-created_date"),
    enabled: !!user,
  });

  const { data: dbCategories = [] } = useQuery({
    queryKey: ["categories", user?.email],
    queryFn: () => base44.entities.Category.list(),
    enabled: !!user,
  });

  // ─── Notion-style Pages ────────────────────────────────────────────
  const { data: pages = [] } = useQuery({
    queryKey: ["pages", user?.email],
    queryFn: () => base44.entities.Page.list("-updated_date"),
    enabled: !!user,
  });

  // Soft-delete: pages carry an optional `deleted_at`. Active pages (no flag) feed
  // the sidebar/editor; trashed pages live in the "Recently deleted" view. Each
  // trashed subtree shares a `deleted_root_id` so it restores/purges as a unit.
  const activePages = useMemo(() => pages.filter(p => !p.deleted_at), [pages]);

  // Indexed Obsidian vault + captures (read-only) — shown in the Memories view.
  const { data: vaultNotes = [] } = useQuery({
    queryKey: ["donna-notes", user?.email],
    queryFn: async () => {
      const r = await base44.functions.invoke("donna", { route: "list-notes" });
      return (r && r.data && r.data.notes) || r?.notes || [];
    },
    enabled: !!user,
    staleTime: 5 * 60 * 1000,
  });
  // Memories = your workspace pages + Donna's vault notes (as read-only nodes).
  const memoryItems = useMemo(() => {
    const vault = vaultNotes.map((n) => ({
      id: `vault_${n.id}`,
      title: n.title || "Untitled",
      content: n.content || "",
      type: "document",
      icon: "file",
      source: "donna",
      folder: n.folder || "",
      updated_date: n.updated_date || null,
      _vault: true,
      obsidian: n.path ? `obsidian://open?path=${encodeURIComponent(n.path)}` : null,
    }));
    return [...activePages, ...vault];
  }, [activePages, vaultNotes]);
  const trashedRoots = useMemo(
    () => pages
      .filter(p => p.deleted_at && (p.deleted_root_id === p.id || !p.deleted_root_id))
      .sort((a, b) => (b.deleted_at || "").localeCompare(a.deleted_at || "")),
    [pages]
  );

  const isMobile = useIsMobile();
  const [view, setView] = useState("home"); // "home" or "page"
  const [selectedPageId, setSelectedPageId] = useState(null);
  // On mobile the sidebar is an overlay — start it closed regardless of the saved
  // desktop preference so it doesn't cover the whole screen on load.
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    if (window.innerWidth < 768) return false;
    return localStorage.getItem("pulse_notion_sidebar") !== "false";
  });


  useEffect(() => {
    // Don't persist the mobile overlay's open/closed state over the desktop preference.
    if (window.innerWidth < 768) return;
    localStorage.setItem("pulse_notion_sidebar", String(sidebarOpen));
  }, [sidebarOpen]);

  const refreshPages = () => queryClient.invalidateQueries({ queryKey: ["pages"] });

  // Template picker state
  const [templatePicker, setTemplatePicker] = useState(null); // { parentId, section } | null

  const handleCreatePage = (parentId = null, section = "private") => {
    // Open template picker instead of creating immediately
    setTemplatePicker({ parentId, section });
  };

  const handleCreateFolder = async (parentId = null) => {
    await base44.entities.Page.create({
      title: "New folder", icon: "folder", is_folder: true, type: "folder",
      parent_id: parentId || null, section: "private", status: "not_started", source: "user",
    });
    refreshPages();
  };

  const handleCreateFromTemplate = async (template) => {
    const ctx = templatePicker || { parentId: null, section: "private" };
    setTemplatePicker(null);
    const payload = {
      title: template.title || "",
      icon: template.icon || "file",
      parent_id: ctx.parentId || null,
      section: ctx.section || "private",
      status: "not_started",
      type: template.type || "whiteboard",
      content: template.content || "",
      whiteboard: template.whiteboard || "",
      dashboard: template.dashboard || "",
      source: "user", // made by you in the workspace (vs Donna's memories)
    };
    const newPage = await base44.entities.Page.create(payload);
    refreshPages();
    setSelectedPageId(newPage.id);
    setView("page");
  };

  // { pageId, patch, message } when the server rejected a page write.
  const [saveIssue, setSaveIssue] = useState(null);

  // Wrapped in useCallback so the reference is stable across renders — otherwise
  // a fresh closure each render resets Whiteboard's 600ms save debounce and thrashes saves.
  const handleUpdatePage = useCallback(async (patch) => {
    if (!selectedPageId) return;
    queryClient.setQueryData(["pages", user?.email], (old = []) =>
      old.map(p => p.id === selectedPageId ? { ...p, ...patch, updated_date: new Date().toISOString() } : p)
    );
    await base44.entities.Page.update(selectedPageId, patch);
  }, [selectedPageId, queryClient, user?.email]);

  // Stable, id-bound saver for the editors. Takes an EXPLICIT page id (never
  // selectedPageId) so a debounced/flushed write always targets the page the edit
  // was made on — even if the user has since switched pages. This is the fix for
  // the cross-write class where a pending save lands on the wrong document.
  const updatePageById = useCallback((pageId, patch) => {
    if (!pageId) return Promise.resolve();
    queryClient.setQueryData(["pages", user?.email], (old = []) =>
      old.map(p => p.id === pageId ? { ...p, ...patch, updated_date: new Date().toISOString() } : p)
    );
    return base44.entities.Page.update(pageId, patch)
      .then(() => setSaveIssue((prev) => (prev && prev.pageId === pageId ? null : prev)))
      .catch((e) => {
        // This rejection used to be swallowed. Combined with the optimistic cache
        // update above, the editing device kept rendering content the server never
        // accepted — so the same page on a phone was missing the image and every edit
        // made after it. Surface it, and keep the patch so it can be retried.
        console.error(e);
        setSaveIssue({ pageId, patch, message: saveFailMessage(e) });
      });
  }, [queryClient, user?.email]);

  // Re-send the patch the server rejected. Only offered when we still hold one.
  const retrySaveIssue = useCallback(() => {
    const issue = saveIssue;
    if (!issue?.patch) return;
    setSaveIssue(null);
    updatePageById(issue.pageId, issue.patch);
  }, [saveIssue, updatePageById]);

  // An editor reporting that it refused to even attempt a save. Stable reference:
  // an inline arrow here would change identity every render and retrigger the
  // editors' autosave effects.
  const reportSaveIssue = useCallback((issue) => {
    if (!selectedPageId) return;
    setSaveIssue({ pageId: selectedPageId, patch: null, ...issue });
  }, [selectedPageId]);

  // Generic version for sidebar actions (rename, move, change icon)
  const handleUpdatePageById = async (pageId, patch) => {
    if (!pageId) return;
    queryClient.setQueryData(["pages", user?.email], (old = []) =>
      old.map(p => p.id === pageId ? { ...p, ...patch, updated_date: new Date().toISOString() } : p)
    );
    try { await base44.entities.Page.update(pageId, patch); } catch (e) { console.error(e); }
  };

  // AI edit document (reorganize / summarize / expand / custom)
  const handleAIEditDoc = async (mode, currentHtml, instruction) => {
    const tmp = document.createElement("div");
    tmp.innerHTML = currentHtml || "";
    const plain = (tmp.textContent || "").trim();
    if (!plain) {
      alert("Add some text first.");
      return null;
    }
    try {
      const res = await base44.functions.invoke("aiEditDoc", {
        text: currentHtml || plain,
        mode,
        instruction,
      });
      return res.data?.html || null;
    } catch (err) {
      console.error("aiEditDoc failed:", err);
      alert("AI edit failed. Please try again.");
      return null;
    }
  };

  // AI Visualize — turn the current document's notes into a whiteboard page
  const [aiVisualizing, setAiVisualizing] = useState(false);
  // Upload → page. The server reads the PDF with Claude and says whether it is a
  // document (HTML for the editor) or a whiteboard (an outline we draw with the
  // existing visualizeNotes route). No page is created unless that succeeds.
  const [importing, setImporting] = useState(null); // file name while working
  const handleImportPdf = async (file, folderId = null) => {
    if (!file) return;
    if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf") {
      alert("Only PDFs can be uploaded for now.");
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      alert("That PDF is over 20 MB. Try a smaller one.");
      return;
    }
    setImporting(file.name);
    try {
      const pdf = await new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result));
        r.onerror = () => reject(new Error("Couldn't read the file"));
        r.readAsDataURL(file);
      });
      const res = await base44.functions.invoke("importPdf", { pdf, filename: file.name });
      const { kind, title, body } = res.data || {};
      if (!body) throw new Error("Nothing came back from the PDF");

      let payload;
      if (kind === "whiteboard") {
        const vis = await base44.functions.invoke("visualizeNotes", { notes: body });
        const objects = vis.data?.objects;
        if (!objects || !objects.length) throw new Error("Couldn't lay that PDF out as a whiteboard");
        payload = { type: "whiteboard", whiteboard: JSON.stringify(objects), content: "" };
      } else {
        // data-type / data-checked (task lists) survive: DOMPurify keeps data-* by default.
        payload = { type: "document", content: DOMPurify.sanitize(body), whiteboard: "" };
      }
      const newPage = await base44.entities.Page.create({
        title: title || file.name.replace(/\.pdf$/i, ""),
        icon: "file",
        parent_id: folderId || null,
        section: "private",
        status: "not_started",
        dashboard: "",
        source: "user",
        ...payload,
      });
      refreshPages();
      setSelectedPageId(newPage.id);
      setView("page");
    } catch (err) {
      console.error("PDF import failed:", err);
      alert(`Couldn't import that PDF: ${err.message || "please try again"}`);
    } finally {
      setImporting(null);
    }
  };

  const handleAIVisualize = async (notesText) => {
    if (!notesText || !notesText.trim()) {
      alert("Add some notes first, then click AI Visualize.");
      return;
    }
    setAiVisualizing(true);
    try {
      const res = await base44.functions.invoke("visualizeNotes", { notes: notesText });
      const { title, style, objects } = res.data || {};
      if (!objects || objects.length === 0) {
        alert("AI couldn't generate a visualization. Try expanding your notes.");
        setAiVisualizing(false);
        return;
      }
      // Create a new whiteboard page next to the current one with the AI objects
      const newPage = await base44.entities.Page.create({
        title: title || `Visual: ${selectedPage?.title || "Notes"}`,
        icon: "spark",
        parent_id: selectedPage?.id || null,
        section: "private",
        status: "not_started",
        type: "whiteboard",
        content: "",
        whiteboard: JSON.stringify(objects),
      });
      refreshPages();
      setSelectedPageId(newPage.id);
      setView("page");
    } catch (err) {
      console.error("AI Visualize failed:", err);
      alert("AI Visualize failed. Please try again.");
    } finally {
      setAiVisualizing(false);
    }
  };

  // Collect a page id plus every descendant id (whole subtree).
  const collectSubtree = (rootId) => {
    const ids = [rootId];
    const walk = (parentId) => {
      pages.filter(p => p.parent_id === parentId).forEach(child => { ids.push(child.id); walk(child.id); });
    };
    walk(rootId);
    return ids;
  };

  // Soft-delete: flag the subtree with deleted_at + deleted_root_id so it moves to
  // "Recently deleted" (restorable) instead of being destroyed. No confirm needed —
  // it's reversible from the Trash view.
  const handleDeletePage = async (page) => {
    const ids = collectSubtree(page.id);
    const deleted_at = new Date().toISOString();
    queryClient.setQueryData(["pages", user?.email], (old = []) =>
      old.map(p => ids.includes(p.id) ? { ...p, deleted_at, deleted_root_id: page.id } : p)
    );
    if (selectedPageId && ids.includes(selectedPageId)) { setSelectedPageId(null); setView("home"); }
    await Promise.all(ids.map(id => base44.entities.Page.update(id, { deleted_at, deleted_root_id: page.id })));
    refreshPages();
  };

  // Restore a trashed subtree (clear the flags).
  const handleRestorePage = async (root) => {
    const ids = pages.filter(p => p.deleted_root_id === root.id || p.id === root.id).map(p => p.id);
    queryClient.setQueryData(["pages", user?.email], (old = []) =>
      old.map(p => ids.includes(p.id) ? { ...p, deleted_at: null, deleted_root_id: null } : p)
    );
    await Promise.all(ids.map(id => base44.entities.Page.update(id, { deleted_at: null, deleted_root_id: null })));
    refreshPages();
  };

  // Permanently destroy a trashed subtree (the old hard-delete behavior).
  const handlePermanentDelete = async (root) => {
    if (!confirm(`Permanently delete "${root.title || 'Untitled'}"? This cannot be undone.`)) return;
    const ids = pages.filter(p => p.deleted_root_id === root.id || p.id === root.id).map(p => p.id);
    queryClient.setQueryData(["pages", user?.email], (old = []) => old.filter(p => !ids.includes(p.id)));
    await Promise.all(ids.map(id => base44.entities.Page.delete(id)));
    refreshPages();
  };

  // Auto-purge trashed pages older than 30 days (runs once per session).
  const purgedRef = useRef(false);
  useEffect(() => {
    if (purgedRef.current || pages.length === 0) return;
    const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const stale = pages.filter(p => p.deleted_at && new Date(p.deleted_at).getTime() < cutoff);
    if (stale.length === 0) return;
    purgedRef.current = true;
    Promise.all(stale.map(p => base44.entities.Page.delete(p.id).catch(() => {}))).then(refreshPages);
  }, [pages]);

  const selectedPage = pages.find(p => p.id === selectedPageId);


  const refresh = () => queryClient.invalidateQueries({ queryKey: ["tasks"] });

  const handleStatusChange = async (task, newStatus) => {
    queryClient.setQueryData(["tasks", user?.email], (old = []) =>
      old.map(t => t.id === task.id ? { ...t, status: newStatus, completed_date: newStatus === "done" ? new Date().toISOString() : t.completed_date } : t)
    );
    const data = { status: newStatus };
    if (newStatus === "done") data.completed_date = new Date().toISOString();
    await base44.entities.Task.update(task.id, data);
    refresh();
  };

  const handleDelete = async (task) => {
    await base44.entities.Task.delete(task.id);
    refresh();
  };

  const handleDescriptionChange = async (task, newDescription) => {
    queryClient.setQueryData(["tasks", user?.email], (old = []) =>
      old.map(t => t.id === task.id ? { ...t, description: newDescription } : t)
    );
    await base44.entities.Task.update(task.id, { description: newDescription });
  };

  const activeFolderCatKeys = folderFilter !== "all" && categoryFolders[folderFilter]
    ? categoryFolders[folderFilter].categoryKeys
    : null;

  const filtered = tasks.filter((t) => {
    if (search && !t.title?.toLowerCase().includes(search.toLowerCase())) return false;
    if (activeFolderCatKeys) {
      if (!activeFolderCatKeys.includes(t.category ?? "work")) return false;
    } else if (categoryFilter !== "all" && t.category !== categoryFilter) {
      return false;
    }
    return true;
  });

  const todayStr = format(new Date(), "yyyy-MM-dd");

  const sortedFiltered = [...filtered]
    .sort((a, b) => {
      if (!a.due_date && !b.due_date) return 0;
      if (!a.due_date) return 1;
      if (!b.due_date) return -1;
      return a.due_date.localeCompare(b.due_date);
    });

  const pastTasks = sortedFiltered.filter(t => t.due_date && t.due_date < todayStr);
  const currentTasks = sortedFiltered.filter(t => !t.due_date || t.due_date >= todayStr);
  const displayTasks = showPastTasks ? sortedFiltered : currentTasks;

  const groupedByDate = displayTasks.reduce((groups, task) => {
    const key = task.due_date || "no-date";
    if (!groups[key]) groups[key] = [];
    groups[key].push(task);
    return groups;
  }, {});

  const pullProgress = Math.min(pullY / PULL_THRESHOLD, 1);
  const showPullIndicator = pullY > 8 || refreshing;

  // The Home view content (existing Tasks UI)
  const homeContent = (
    <div
      ref={scrollRef}
      data-scroll-container
      className="max-w-3xl mx-auto px-4 py-6 space-y-5 w-full"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
    >
      {/* Pull-to-refresh */}
      {showPullIndicator && (
        <div className="flex justify-center -mb-4 transition-all" style={{ height: refreshing ? PULL_THRESHOLD : pullY }}>
          <Loader2 className={`h-5 w-5 text-blue-400 self-center ${refreshing ? "animate-spin" : ""}`} style={{ opacity: pullProgress }} />
        </div>
      )}

      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <button onClick={() => navigate(-1)} className="p-2 -ml-2 rounded-lg hover:bg-white/5 text-gray-500 transition-colors">
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div>
            <h1 className="text-lg font-semibold text-gray-100">Tasks</h1>
            <p className="text-xs text-gray-600">{displayTasks.length} upcoming{pastTasks.length > 0 ? ` · ${pastTasks.length} past` : ""}</p>
          </div>
        </div>
        <Button onClick={() => setShowAdd(true)} size="sm" className="bg-blue-600 hover:bg-blue-500 text-white rounded-lg gap-1.5 h-8 text-xs px-3">
          <Plus className="h-3.5 w-3.5" /> New
        </Button>
      </div>

      {/* Search + Filters */}
      <div className="space-y-2">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-600" />
          <Input
            placeholder="Search..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9 h-9 rounded-lg bg-[#2a2b2d] border-white/5 text-sm text-gray-200 placeholder-gray-600 focus:border-blue-500/30"
          />
        </div>
        <div className="flex gap-2">
          <Select value={folderFilter} onValueChange={(v) => { setFolderFilter(v); if (v !== "all") setCategoryFilter("all"); }}>
            <SelectTrigger className="h-8 rounded-lg bg-[#2a2b2d] border-white/5 text-xs text-gray-300 flex-1">
              <div className="flex items-center gap-1.5">
                <Folder className="h-3 w-3 text-blue-400" />
                <SelectValue />
              </div>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Folders</SelectItem>
              {categoryFolders.map((f, i) => (
                <SelectItem key={i} value={String(i)}>{f.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={categoryFilter} onValueChange={(v) => { setCategoryFilter(v); if (v !== "all") setFolderFilter("all"); }}>
            <SelectTrigger className="h-8 rounded-lg bg-[#2a2b2d] border-white/5 text-xs text-gray-300 flex-1"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Categories</SelectItem>
              {dbCategories.length > 0
                ? dbCategories.map(c => <SelectItem key={c.key} value={c.key}>{c.label}</SelectItem>)
                : <>
                    <SelectItem value="work">Work</SelectItem>
                    <SelectItem value="personal">Personal</SelectItem>
                    <SelectItem value="health">Health</SelectItem>
                    <SelectItem value="learning">Learning</SelectItem>
                    <SelectItem value="creative">Creative</SelectItem>
                  </>
              }
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Notepad */}
      <div className="rounded-lg border border-white/5 bg-[#2a2b2d] overflow-hidden">
        <button
          onClick={toggleNotepad}
          className="flex items-center justify-between w-full px-3 py-2 hover:bg-white/[0.03] transition-colors"
        >
          <div className="flex items-center gap-2">
            <StickyNote className="h-3.5 w-3.5 text-amber-400/70" />
            <span className="text-xs font-medium text-gray-400">Notes</span>
            {notepadSaved && <span className="text-[10px] text-emerald-500">Saved</span>}
          </div>
          {notepadOpen ? <ChevronUp className="h-3.5 w-3.5 text-gray-600" /> : <ChevronDown className="h-3.5 w-3.5 text-gray-600" />}
        </button>
        {notepadOpen && (
          <div className="px-3 pb-3">
            <textarea
              value={notepadText}
              onChange={handleNotepadChange}
              placeholder="Jot something down..."
              rows={4}
              onKeyDown={handleTextareaTab}
              style={{ tabSize: 4 }}
              className="w-full bg-[#1e1f20] border border-white/5 rounded-md px-3 py-2 text-xs text-gray-300 placeholder-gray-700 focus:outline-none focus:border-white/10 resize-y min-h-[80px]"
            />
          </div>
        )}
      </div>

      {/* Past tasks toggle */}
      {pastTasks.length > 0 && (
        <button
          onClick={() => setShowPastTasks(!showPastTasks)}
          className="flex items-center gap-1.5 text-[11px] text-gray-600 hover:text-gray-400 transition-colors"
        >
          <History className="h-3 w-3" />
          {showPastTasks ? "Hide past" : `${pastTasks.length} past`}
        </button>
      )}

      {/* Task List */}
      <div>
        {isLoading && (
          <div className="text-center py-16 text-gray-600 text-xs">Loading...</div>
        )}

        {!isLoading && Object.keys(groupedByDate).length > 0 && (
          <div className="space-y-1">
            {Object.entries(groupedByDate).map(([dateKey, dateTasks]) => {
              const isNoDate = dateKey === "no-date";
              const dateObj = !isNoDate ? parseISO(dateKey) : null;
              const isTodayDate = dateObj && isToday(dateObj);
              return (
                <div key={dateKey} ref={isTodayDate ? todayRef : undefined}>
                  <div className={`sticky top-0 z-10 flex items-center gap-2 py-2 px-1 mt-3 first:mt-0 ${isTodayDate ? "bg-[#1e1f20]/95 backdrop-blur-sm" : "bg-[#1e1f20]"}`}>
                    {isTodayDate && <div className="h-1.5 w-1.5 rounded-full bg-blue-400 animate-pulse" />}
                    <span className={`text-[11px] font-medium tracking-wide ${isTodayDate ? "text-blue-400" : "text-gray-600"}`}>
                      {isNoDate ? "No Date" : isTodayDate ? `Today, ${format(dateObj, "MMM d")}` : format(dateObj, "EEE, MMM d")}
                    </span>
                    <div className="flex-1 h-px bg-white/5 ml-2" />
                    <span className="text-[10px] text-gray-700">{dateTasks.length}</span>
                  </div>
                  <div className="rounded-lg border border-white/5 bg-[#2a2b2d]/50 divide-y divide-white/[0.03]">
                    <AnimatePresence>
                      {dateTasks.map((task) => (
                        <TaskCard
                          key={task.id}
                          task={task}
                          categories={dbCategories}
                          onStatusChange={handleStatusChange}
                          onDelete={handleDelete}
                          onDescriptionChange={handleDescriptionChange}
                          onStartFocus={(t) => {
                            window.location.href = createPageUrl("Focus") + `?taskId=${t.id}&taskTitle=${encodeURIComponent(t.title)}`;
                          }}
                        />
                      ))}
                    </AnimatePresence>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {!isLoading && displayTasks.length === 0 && (
          <div className="text-center py-20">
            <p className="text-gray-600 text-xs">No upcoming tasks</p>
            {pastTasks.length > 0 && !showPastTasks && (
              <button onClick={() => setShowPastTasks(true)} className="text-blue-500 text-xs mt-2 hover:text-blue-400">
                Show {pastTasks.length} past
              </button>
            )}
            <div className="mt-3">
              <Button variant="ghost" onClick={() => setShowAdd(true)} size="sm" className="text-blue-500 hover:text-blue-400 text-xs h-8">
                Create a task
              </Button>
            </div>
          </div>
        )}
      </div>

      <AddTaskDialog open={showAdd} onOpenChange={setShowAdd} onCreated={refresh} />
    </div>
  );

  return (
    <div className="flex h-full bg-[#1e1f20] overflow-hidden">
      {/* Notion-style Sidebar — inline on desktop, slide-over overlay on mobile */}
      {sidebarOpen && isMobile && (
        <div
          className="fixed inset-0 z-40 bg-black/50 md:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}
      {sidebarOpen && (
        <div
          className={isMobile ? "fixed top-0 bottom-0 left-0 z-50" : "contents"}
          style={isMobile ? { paddingTop: "env(safe-area-inset-top)" } : undefined}
        >
        <NotionSidebar
          pages={activePages}
          user={user}
          view={view}
          selectedPageId={selectedPageId}
          trashCount={trashedRoots.length}
          onSelectHome={() => { setView("home"); setSelectedPageId(null); if (isMobile) setSidebarOpen(false); }}
          onSelectMemories={() => { setView("memories"); setSelectedPageId(null); if (isMobile) setSidebarOpen(false); }}
          onSelectTrash={() => { setView("trash"); setSelectedPageId(null); if (isMobile) setSidebarOpen(false); }}
          onSelectPage={(p) => { setSelectedPageId(p.id); setView("page"); if (isMobile) setSidebarOpen(false); }}
          onCreatePage={handleCreatePage}
          onDeletePage={handleDeletePage}
          onUpdatePage={handleUpdatePageById}
        />
        </div>
      )}

      {/* Main content area */}
      <div className="flex-1 flex flex-col overflow-hidden min-w-0">
        {/* Top bar with sidebar toggle */}
        <div className="flex items-center gap-2 px-3 py-2 border-b border-white/[0.04] shrink-0">
          <button
            onClick={() => setSidebarOpen(!sidebarOpen)}
            className="p-1.5 rounded hover:bg-white/[0.05] text-gray-500 transition-colors"
            title={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
          >
            {sidebarOpen ? <PanelLeftClose className="h-4 w-4" /> : <PanelLeftOpen className="h-4 w-4" />}
          </button>
          {view === "page" && selectedPage && (
            <div className="flex items-center gap-1.5 text-[12.5px] text-gray-500">
              <span className="text-gray-700">/</span>
              <span className="truncate">{selectedPage.title || "Untitled"}</span>
            </div>
          )}
          <div className="flex-1" />
          {importing && (
            <div className="flex min-w-0 items-center gap-2 px-2.5 py-1 rounded-md bg-blue-500/10 border border-blue-500/20 text-[11.5px] text-blue-300">
              <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
              <span className="truncate">Importing {importing}… this can take a minute</span>
            </div>
          )}
          {aiVisualizing && (
            <div className="flex items-center gap-2 px-2.5 py-1 rounded-md bg-purple-500/10 border border-purple-500/20 text-[11.5px] text-purple-300">
              <Loader2 className="h-3 w-3 animate-spin" />
              <span>AI is visualizing your notes...</span>
            </div>
          )}
          <PageSwitcher currentPageName="Tasks" />
        </div>

        {/* Body — Home tasks view OR page editor based on type */}
        <div className="flex-1 overflow-hidden flex flex-col">
          {view === "trash" ? (
            <TrashView
              pages={trashedRoots}
              onRestore={handleRestorePage}
              onPurge={handlePermanentDelete}
            />
          ) : view === "memories" ? (
            <MemoriesView
              pages={memoryItems}
              onOpen={(p) => { setSelectedPageId(p.id); setView("page"); }}
              onDelete={handleDeletePage}
              onUpdate={handleUpdatePageById}
            />
          ) : view === "page" && selectedPage ? (() => {
            const pageType = selectedPage.type || "whiteboard";
            const iconCfg = ICON_MAP[selectedPage.icon] || ICON_MAP.file;
            const PageIcon = iconCfg.icon;
            const header = (
              <div className="flex items-center gap-2 px-4 py-2 border-b border-white/[0.05] bg-[#1c1d1e] shrink-0">
                <PageIcon className={`h-4 w-4 ${iconCfg.color}`} />
                <input
                  value={selectedPage.title || ""}
                  onChange={(e) => handleUpdatePage({ title: e.target.value })}
                  placeholder="Untitled"
                  className="flex-1 bg-transparent text-sm font-medium text-gray-100 placeholder-gray-600 focus:outline-none"
                />
                <span className="text-[10px] text-gray-600 uppercase tracking-wider">
                  {pageType === "notion" ? "Page" : pageType === "document" ? "Document" : pageType === "dashboard" ? "Dashboard" : "Whiteboard"}
                </span>
              </div>
            );
            // Shown only for the page that actually failed to save, so the user finds
            // out here rather than on another device that's missing the content.
            const saveBanner = saveIssue && saveIssue.pageId === selectedPage.id ? (
              <div className="flex items-start gap-2 px-4 py-2 border-b border-amber-500/20 bg-amber-500/[0.08] shrink-0">
                <AlertTriangle className="h-3.5 w-3.5 text-amber-400 mt-[2px] shrink-0" />
                <span className="flex-1 text-[12px] leading-snug text-amber-200/90">{saveIssue.message}</span>
                {saveIssue.patch ? (
                  <button
                    onClick={retrySaveIssue}
                    className="text-[11px] font-medium text-amber-200 hover:text-white px-2 py-0.5 rounded border border-amber-500/30 hover:bg-amber-500/20 shrink-0"
                  >
                    Retry
                  </button>
                ) : null}
              </div>
            ) : null;

            if (pageType === "notion") {
              return (
                <>
                  {header}
                  {saveBanner}
                  <div className="flex-1 overflow-y-auto">
                    <NotionPageView key={selectedPage.id} page={selectedPage} onSave={updatePageById} onDelete={() => handleDeletePage(selectedPage)} />
                  </div>
                </>
              );
            }
            if (pageType === "document") {
              return (
                <>
                  {header}
                  {saveBanner}
                  <DocumentView
                    key={selectedPage.id}
                    page={selectedPage}
                    onSave={updatePageById}
                    onAIVisualize={handleAIVisualize}
                    onAIEdit={handleAIEditDoc}
                    onOpenLink={(title) => {
                      const t = (title || "").trim().toLowerCase();
                      const pg = activePages.find((p) => (p.title || "").trim().toLowerCase() === t);
                      if (pg) { setSelectedPageId(pg.id); setView("page"); }
                    }}
                  />
                </>
              );
            }
            // The dashboard draws its own header (eyebrow + title + saved state),
            // so the generic dark page header is deliberately not rendered here.
            if (pageType === "dashboard") {
              return <DashboardView key={selectedPage.id} page={selectedPage} onSave={updatePageById} />;
            }
            // Default: whiteboard
            return (
              <Suspense key={selectedPage.id} fallback={<div className="flex h-full items-center justify-center text-sm text-gray-500">Loading whiteboard…</div>}>
                <Whiteboard page={selectedPage} onSave={updatePageById} onSaveIssue={reportSaveIssue} headerSlot={<>{header}{saveBanner}</>} />
              </Suspense>
            );
          })() : (
            <DocsHome
              pages={activePages}
              user={user}
              onOpen={(p) => { setSelectedPageId(p.id); setView("page"); }}
              onCreate={(type) => handleCreateFromTemplate({ type, icon: type === "dashboard" ? "grad" : "file", title: "" })}
              onUpload={handleImportPdf}
              onDelete={handleDeletePage}
              onUpdate={handleUpdatePageById}
              onCreateFolder={handleCreateFolder}
              onMove={handleUpdatePageById}
            />
          )}
        </div>

        {/* Template Picker Modal */}
        <TemplatePicker
          open={!!templatePicker}
          onClose={() => setTemplatePicker(null)}
          onCreate={handleCreateFromTemplate}
        />
      </div>
    </div>
  );
}
