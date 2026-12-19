import React, { useEffect, useState } from 'react';
import { CheckSquare, Square, Trash2, X } from 'lucide-react';

interface SelectionBarProps {
  selectedCount: number;
  totalVisibleCount: number;
  allVisibleSelected: boolean;
  onToggleSelectAll: () => void;
  onClearSelection: () => void;
  onDeleteSelected: () => Promise<void>;
  extraActions?: React.ReactNode;
  disabled?: boolean;
}

export const SelectionBar: React.FC<SelectionBarProps> = ({
  selectedCount,
  totalVisibleCount,
  allVisibleSelected,
  onToggleSelectAll,
  onClearSelection,
  onDeleteSelected,
  extraActions,
  disabled = false,
}) => {
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  useEffect(() => {
    if (selectedCount === 0) {
      setConfirming(false);
      setDeleteError('');
    }
  }, [selectedCount]);

  if (totalVisibleCount === 0 && selectedCount === 0) {
    return null;
  }

  async function handleConfirm() {
    if (deleting || disabled) return;
    setDeleting(true);
    setDeleteError('');
    try {
      await onDeleteSelected();
      setConfirming(false);
    } catch (err) {
      setDeleteError(
        err instanceof Error ? err.message : 'Échec de la suppression des éléments sélectionnés.'
      );
    } finally {
      setDeleting(false);
    }
  }

  if (selectedCount === 0) {
    return null;
  }

  return (
    <div className="space-y-2 px-4 py-2.5 bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-900 rounded-lg text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-semibold text-sky-900 dark:text-sky-200 font-mono tabular-nums whitespace-nowrap">
            {selectedCount} élément(s) sélectionné(s)
          </span>
          <button
            type="button"
            onClick={onToggleSelectAll}
            disabled={disabled || deleting}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 rounded-md font-medium whitespace-nowrap shrink-0 cursor-pointer"
          >
            {allVisibleSelected ? (
              <>
                <CheckSquare className="w-3.5 h-3.5 text-sky-700 dark:text-sky-400" />
                <span>Tout désélectionner</span>
              </>
            ) : (
              <>
                <Square className="w-3.5 h-3.5 text-slate-500" />
                <span>Tout sélectionner ({totalVisibleCount})</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={onClearSelection}
            disabled={disabled || deleting}
            className="inline-flex items-center gap-1 px-2 py-1 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            <span>Vider la sélection</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {extraActions}
          {confirming ? (
            <div className="inline-flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium text-red-700 dark:text-red-300">
                Suppression définitive :
              </span>
              <button
                type="button"
                disabled={disabled || deleting}
                onClick={() => void handleConfirm()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-red-700 hover:bg-red-800 disabled:opacity-50 text-white font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{deleting ? 'Suppression…' : `Confirmer (${selectedCount})`}</span>
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => {
                  setConfirming(false);
                  setDeleteError('');
                }}
                className="px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
              >
                Annuler
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={disabled || deleting}
              onClick={() => {
                setDeleteError('');
                setConfirming(true);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Supprimer la sélection ({selectedCount})</span>
            </button>
          )}
        </div>
      </div>
      {deleteError && (
        <p role="alert" className="text-red-700 dark:text-red-300 font-medium">
          {deleteError}
        </p>
      )}
    </div>
  );
};
