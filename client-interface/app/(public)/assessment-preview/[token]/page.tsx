'use client';

import { useMemo, useState } from 'react';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { EyeOff, Loader2 } from 'lucide-react';

import { PreviewBar } from '@/components/apply/AssessmentLaunch';
import { AssessmentRunner, type RunnerAssessment } from '@/components/apply/AssessmentRunner';
import { publicApi } from '@/lib/services/public-api';
import { qk } from '@/lib/query/keys';
import { getErrorCode } from '@/lib/utils/api-error';

/**
 * An assessment exactly as an applicant takes it, opened from a link an admin
 * shared with someone outside Pathment: the applicant's own runner in preview
 * mode, so the two can never look different. No login, nothing saved. The server sends only the applicant's
 * view (no points, answers or rubrics), and stops answering the moment the
 * admin switches the link off.
 */
export default function SharedAssessmentPreviewPage() {
  const { token } = useParams<{ token: string }>();
  const query = useQuery({
    queryKey: qk.public.assessmentPreview(token),
    queryFn: () => publicApi.getAssessmentPreview(token),
    enabled: !!token,
    retry: false,
    // Coming back to the tab must not disturb a preview in progress.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  // "Start again" remounts the runner: a preview keeps nothing between runs.
  const [run, setRun] = useState(0);
  const restart = () => setRun((n) => n + 1);

  const assessment = useMemo<RunnerAssessment | null>(() => {
    const a = query.data;
    if (!a) return null;
    return {
      id: a.id,
      title: a.title,
      description: a.description || undefined,
      instructions: a.instructions || undefined,
      timeLimitMins: a.timeLimitMins ?? null,
      enforceTimeLimit: !!a.enforceTimeLimit,
      proctored: !!a.proctored,
      required: true,
      questions: a.questions,
    };
  }, [query.data]);

  if (query.isLoading) {
    return <div className="flex justify-center py-24"><Loader2 className="w-7 h-7 animate-spin text-brand-600" /></div>;
  }
  if (query.isError || !assessment) {
    const gone = getErrorCode(query.error) === 'NOT_FOUND';
    return (
      <div className="max-w-md mx-auto px-4 py-24 text-center">
        <EyeOff className="w-10 h-10 mx-auto text-slate-400" />
        <h1 className="mt-4 text-lg font-semibold text-slate-900">{gone ? 'This preview is not available' : 'Could not load this preview'}</h1>
        <p className="mt-2 text-sm text-slate-500">
          {gone
            ? 'The link may be wrong, or whoever shared it has turned it off. Ask them for a new link.'
            : 'Check your connection and reload the page.'}
        </p>
      </div>
    );
  }

  return (
    <>
      <PreviewBar onRestart={restart} />
      <div className="mx-auto max-w-3xl px-4 pb-12 pt-4">
        <AssessmentRunner
          key={run}
          token={`preview:${token}`}
          assessment={assessment}
          submission={null}
          canEdit
          onChanged={() => {}}
          preview={{ onRestart: restart }}
        />
      </div>
    </>
  );
}
