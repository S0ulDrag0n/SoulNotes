// Shared markdown components for consistent GFM rendering
// Used by SummaryPanel

import type { Components } from 'react-markdown';

export const markdownComponents: Components = {
  // Lists
  ul: (props) => (
    <ul className="list-disc list-inside space-y-1 my-3" {...props} />
  ),
  ol: (props) => (
    <ol className="list-decimal list-inside space-y-1 my-3" {...props} />
  ),
  // Paragraphs and headers
  p: (props) => <p className="mb-4 leading-relaxed" {...props} />,
  h1: (props) => (
    <h1 className="text-xl font-bold mt-8 mb-4 first:mt-0 tracking-tight" {...props} />
  ),
  h2: (props) => (
    <h2 className="text-lg font-semibold mt-6 mb-3 first:mt-0 tracking-tight" {...props} />
  ),
  h3: (props) => (
    <h3 className="text-base font-semibold mt-5 mb-2 first:mt-0" {...props} />
  ),
  h4: (props) => (
    <h4 className="text-sm font-semibold mt-4 mb-2 first:mt-0" {...props} />
  ),
  // GFM: Tables
  table: (props) => (
    <div className="overflow-x-auto my-3">
      <table className="min-w-full border-collapse border border-[var(--sn-border-strong)]" {...props} />
    </div>
  ),
  thead: (props) => (
    <thead className="bg-[var(--sn-surface-2)]" {...props} />
  ),
  th: (props) => (
    <th className="border border-[var(--sn-border-strong)] px-3 py-2 text-left font-semibold" {...props} />
  ),
  td: (props) => (
    <td className="border border-[var(--sn-border-strong)] px-3 py-2" {...props} />
  ),
  // GFM: Task lists (checkboxes)
  input: (props) => {
    if (props.type === 'checkbox') {
      return (
        <input
          type="checkbox"
          className="mr-2 h-4 w-4 rounded border-[var(--sn-border-strong)] accent-[var(--sn-accent)]"
          disabled
          {...props}
        />
      );
    }
    return <input {...props} />;
  },
  // GFM: Strikethrough
  del: (props) => (
    <del className="line-through text-[var(--sn-muted)]" {...props} />
  ),
  // Links
  a: (props) => (
    <a
      className="text-[var(--sn-accent)] hover:underline"
      target="_blank"
      rel="noopener noreferrer"
      {...props}
    />
  ),
};
