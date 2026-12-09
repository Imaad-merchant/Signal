import React from "react";
import { useNavigate } from "react-router-dom";
import { createPageUrl } from "@/utils";
import { NAV_ITEMS } from "./navItems";

// Calendar / Tasks / Settings switcher that sits inside each page's own top bar,
// so navigation takes no space of its own (it replaced the floating bottom dock).
// Icons only on phones; labels appear from md up.
export default function PageSwitcher({ currentPageName, className = "" }) {
  const navigate = useNavigate();

  const go = (page) => {
    if (currentPageName === page) {
      // Re-tapping the current page scrolls it to the top and lets the page reset
      // its own state (Tasks listens for "tab-reset").
      const scrollable = document.querySelector("main [data-scroll-container], main .overflow-y-auto, main .overflow-auto");
      if (scrollable) scrollable.scrollTo({ top: 0, behavior: "smooth" });
      else window.scrollTo({ top: 0, behavior: "smooth" });
      window.dispatchEvent(new CustomEvent("tab-reset", { detail: { page } }));
    } else {
      navigate(createPageUrl(page));
    }
  };

  return (
    <nav
      aria-label="Primary"
      className={`flex shrink-0 items-center rounded-md border border-white/[0.06] bg-[#252627] p-0.5 ${className}`}
    >
      {NAV_ITEMS.map(({ label, icon: Icon, page }) => {
        const active = currentPageName === page;
        return (
          <button
            key={page}
            type="button"
            onClick={() => go(page)}
            title={label}
            aria-label={label}
            aria-current={active ? "page" : undefined}
            className={`flex items-center gap-1.5 rounded px-1.5 py-1.5 md:px-2 text-[11px] font-medium transition-colors ${
              active ? "bg-white/10 text-blue-300" : "text-gray-500 hover:bg-white/5 hover:text-gray-300"
            }`}
          >
            <Icon className="h-3.5 w-3.5" strokeWidth={active ? 2.4 : 2} />
            <span className="hidden md:inline">{label}</span>
          </button>
        );
      })}
    </nav>
  );
}
