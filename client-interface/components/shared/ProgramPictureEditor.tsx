'use client';

import { useState } from 'react';
import { ImagePlus } from 'lucide-react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import programManagementApi from '@/lib/services/program-api';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { PICTURE_MAX_BYTES, PICTURE_MESSAGES, PICTURE_MIN_SIDE } from '@/lib/utils/program-picture';
import { useConfirm } from '@/lib/context/ConfirmContext';
import { ImageCropUploader } from './ImageCropUploader';
import { ProgramPicture } from './ProgramPicture';

/**
 * Add, change or remove a program's picture. Saves on its own, apart from the
 * rest of the form: the server has a narrower rule for it (`canEditPicture`)
 * and does not tell members about it.
 */
export function ProgramPictureEditor({ programId, name, pictureUrl }: {
  programId: string;
  name: string;
  pictureUrl?: string | null;
}) {
  const client = useQueryClient();
  const confirm = useConfirm();
  const [current, setCurrent] = useState(pictureUrl ?? null);
  const [cropOpen, setCropOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const saved = (url: string | null) => {
    setCurrent(url);
    // The picture rides along with the program's name in nearly every list, so
    // refresh whatever is on screen rather than keep a list of keys.
    void client.invalidateQueries();
  };

  const remove = async () => {
    if (!(await confirm({
      title: 'Remove this picture?',
      description: 'The program’s initials will show in its place.',
      confirmLabel: 'Remove picture',
    }))) return;
    setBusy(true);
    try {
      await programManagementApi.programs.removePicture(programId);
      saved(null);
      toast.success('Program picture removed');
    } catch (error) {
      toast.error(extractApiErrorMessage(error, 'Could not remove the picture. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center gap-4">
      <ProgramPicture name={name} src={current} size="md" />
      <div className="min-w-0">
        <p className="text-sm font-medium text-slate-700">
          Program picture <span className="font-normal text-slate-400">(optional)</span>
        </p>
        <p className="mt-0.5 text-xs text-slate-500">PNG or JPG, up to 5 MB. Shown beside this program&apos;s name.</p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => setCropOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <ImagePlus className="h-4 w-4" aria-hidden />
            {current ? 'Change picture' : 'Add picture'}
          </button>
          {current && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void remove()}
              className="px-2 py-1.5 text-sm text-slate-500 hover:text-slate-700 disabled:opacity-50"
            >
              Remove
            </button>
          )}
        </div>
      </div>

      <ImageCropUploader
        open={cropOpen}
        onClose={() => setCropOpen(false)}
        shape="rectangle"
        aspectRatio={1}
        maxBytes={PICTURE_MAX_BYTES}
        minSide={PICTURE_MIN_SIDE}
        messages={PICTURE_MESSAGES}
        title="Program picture"
        description="Drag to reposition, slide to zoom."
        successMessage="Program picture saved"
        saveLabel="Save picture"
        previewSizes={[24, 40, 56]}
        upload={(blob) => programManagementApi.programs.uploadPicture(programId, blob)}
        onUploaded={(url) => saved(url || null)}
      />
    </div>
  );
}

export default ProgramPictureEditor;
