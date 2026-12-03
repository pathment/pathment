'use client';

import { useMemo } from 'react';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { EyeOff, Loader2 } from 'lucide-react';

import { AssessmentPreview } from '@/components/admin/AssessmentPreview';
import { publicApi } from '@/lib/services/public-api';
import { qk } from '@/lib/query/keys';
import { getErrorCode } from '@/lib/utils/api-error';

/**
 * A read-only preview of an assessment, opened from a link an admin shared with
 * someone outside Pathment. No login. The server sends only the applicant's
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
  });

  const data = useMemo(() => {
    const a = query.data;
    if (!a) return null;
    return {
      assessment: {
        title: a.title,
        description: a.description || '',
        instructions: a.instructions || '',
        timeLimitMins: a.timeLimitMins ?? null,
        enforceTimeLimit: !!a.enforceTimeLimit,
        proctored: !!a.proctored,
      },
      questions: a.questions.map((q) => ({
        id: q.id, type: q.type, prompt: q.prompt, required: q.required,
        options: q.options || [], config: q.config || {},
        // The shared view carries no scoring; the page never shows an answer key.
        points: 0, correctOptionIds: [], rubric: '',
      })),
    };
  }, [query.data]);

  if (query.isLoading) {
    return <div className="flex justify-center py-24"><Loader2 className="w-7 h-7 animate-spin text-brand-600" /></div>;
  }
  if (query.isError || !data) {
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

  return <AssessmentPreview open variant="page" onClose={() => {}} data={data} />;
}
