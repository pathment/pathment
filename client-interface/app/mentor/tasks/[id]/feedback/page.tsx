'use client';

import { use } from 'react';
import { sanitizeHtml } from '@/lib/utils/richText';
import { toExternalHref } from '@/lib/utils/url';
import {
  Star,
  Send,
  CheckCircle2,
  AlertCircle,
  ExternalLink,
  User,
  Calendar,
  RotateCw,
  ThumbsUp,
  Loader2
} from 'lucide-react';
import RichTextEditor from '@/components/shared/RichTextEditor';
import { SubmissionFileList } from '@/components/shared/SubmissionFileList';
import { ResourceError } from '@/components/shared/ResourceError';
import { useMentorTaskFeedback } from '@/lib/hooks/mentor';
import { PageHeader } from '@/components/admin/ui';
import { Spinner } from '@/components/shared/LoadingSpinner';

interface PageProps {
  params: Promise<{ id: string }>;
}

export default function FeedbackProvision({ params }: PageProps) {
  const resolvedParams = use(params);
  const {
    task,
    submission,
    loading,
    isSubmitting,
    showSuccess,
    alreadyReviewed,
    rating,
    hoveredRating,
    feedbackText,
    revisionNotes,
    decision,
    pointsAwarded,
    inlineFeedback,
    error,
    ratingError,
    feedbackError,
    decisionError,
    revisionError,
    pointsError,
    setRating,
    setHoveredRating,
    setFeedbackText,
    setRevisionNotes,
    setDecision,
    setPointsAwarded,
    setRatingError,
    setFeedbackError,
    setDecisionError,
    setRevisionError,
    setPointsError,
    addInlineFeedback,
    updateInlineFeedback,
    removeInlineFeedback,
    handleSubmit,
    errorStatus,
  } = useMentorTaskFeedback(resolvedParams.id);

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <Loader2 className="w-12 h-12 animate-spin text-brand-600" />
      </div>
    );
  }

  if (!task || !submission) {
    return (
      <ResourceError
        status={errorStatus ?? (task ? null : 404)}
        resource="submission"
        message={error}
        backHref="/mentor/approvals"
        backLabel="Back to Approvals"
      />
    );
  }

  const taskTitle = task.roadmapTask?.title || task.title;
  const taskDescription = task.roadmapTask?.description || task.description;
  const taskDeliverable = task.roadmapTask?.deliverable || task.deliverable;
  const acceptanceCriteria = task.roadmapTask?.acceptanceCriteria || task.acceptanceCriteria || [];
  const maxPoints = Number(
    task.pointsBase ?? task.roadmapTask?.pointsBase ?? task.points ?? 10,
  ) || 10;
  const sortedExtensions = (task.submissions || [])
    .filter((s: any) => s.extensionRequested)
    .sort((a: any, b: any) => (b.version || 0) - (a.version || 0));

  return (
    <div className="space-y-6">
      {/* Header */}
      <PageHeader
        backHref="/mentor/tasks"
        backLabel="Back to Review Queue"
      />

      {/* Success Message */}
      {showSuccess && (
        <div className="p-4 bg-green-50 border border-green-200 rounded-xl flex items-start gap-3">
          <CheckCircle2 className="w-5 h-5 text-green-600 shrink-0 mt-0.5" />
          <div>
            <p className="text-green-900">{alreadyReviewed ? 'Review updated successfully!' : 'Feedback submitted successfully!'}</p>
            <p className="text-green-700 text-sm mt-1">Your mentee will be notified.</p>
          </div>
        </div>
      )}

      {/* Error Message */}
      {error && (
        <div className="p-4 bg-red-50 border border-red-200 rounded-xl flex items-start gap-3">
          <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
          <p className="text-red-900">{error}</p>
        </div>
      )}

      {/* Mentee & Task Info */}
      <div className="bg-card rounded-2xl border border-slate-200 p-6">
        <div className="flex items-start gap-4 mb-4">
          <div className="w-12 h-12 bg-slate-200 rounded-full flex items-center justify-center shrink-0">
            <User className="w-6 h-6 text-slate-600" />
          </div>
          <div className="flex-1">
            <h2 className="text-slate-900 mb-1">
              {task.mentee?.firstName} {task.mentee?.lastName}
            </h2>
            <p className="text-slate-600 text-sm mb-3">{task.enrollment?.program?.name}</p>
            <div className="flex items-center gap-4 text-sm text-slate-600">
              <span className="flex items-center gap-1">
                <Calendar className="w-4 h-4" />
                Submitted {new Date(submission.submittedAt).toLocaleDateString()}
              </span>
              {submission.version > 1 && (
                <span className="px-2 py-0.5 bg-blue-100 text-blue-700 rounded text-xs">
                  Version {submission.version}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="border-t pt-4">
          <div className="flex items-center gap-3 mb-2">
            <h3 className="text-lg text-slate-900">{taskTitle}</h3>
            {task.isCustomTask && (
              <span className="px-2 py-1 bg-purple-100 text-purple-700 text-xs rounded">Custom</span>
            )}
            <span className={`px-2 py-1 text-xs rounded ${
              task.difficulty === 'beginner' ? 'bg-green-100 text-green-700' :
              task.difficulty === 'intermediate' ? 'bg-yellow-100 text-yellow-700' :
              'bg-red-100 text-red-700'
            }`}>
              {task.difficulty}
            </span>
          </div>
          {taskDescription && (/<[a-z][\s\S]*>/i.test(taskDescription)
            ? <div className="prose prose-sm max-w-none dark:prose-invert text-slate-600 dark:text-slate-300 mb-4" dangerouslySetInnerHTML={{ __html: sanitizeHtml(taskDescription) }} />
            : <p className="text-slate-600 text-sm mb-4 whitespace-pre-wrap">{taskDescription}</p>)}

          {taskDeliverable && (
            <div className="mb-4 p-3 bg-blue-50 border border-blue-200 rounded-lg">
              <p className="text-sm text-blue-900"><strong>Expected Deliverable:</strong> {taskDeliverable}</p>
            </div>
          )}

          {acceptanceCriteria.length > 0 && (
            <div className="mb-4">
              <h4 className="text-sm text-slate-700 mb-2">Acceptance Criteria</h4>
              <ul className="space-y-1">
                {acceptanceCriteria.map((criterion: string, index: number) => (
                  <li key={index} className="flex items-start gap-2 text-sm text-slate-600">
                    <CheckCircle2 className="w-4 h-4 text-green-600 shrink-0 mt-0.5" />
                    {criterion}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {submission.extensionRequested && (
            <div className="p-3 bg-orange-50 border border-orange-200 rounded-lg">
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-orange-600 mt-0.5" />
                <div>
                  <p className="text-sm text-orange-900 font-medium">Extension Requested</p>
                  <p className="text-sm text-orange-700">{submission.extensionDays} days - {submission.extensionReason}</p>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Submission Content */}
      <div className="bg-card rounded-2xl border border-slate-200 p-6">
        <h3 className="text-lg text-slate-900 mb-4">Mentee&apos;s Submission</h3>
        
        <div className="prose prose-sm max-w-none mb-6 p-4 bg-slate-50 rounded-lg">
          <div dangerouslySetInnerHTML={{ __html: sanitizeHtml(submission.submissionText) }} />
        </div>

        {/* Links */}
        {submission.submissionUrls && submission.submissionUrls.length > 0 && (
          <div className="mb-6">
            <h4 className="text-sm text-slate-700 mb-3">Project Links</h4>
            <div className="space-y-2">
              {submission.submissionUrls.map((url: string, index: number) => (
                <a
                  key={index}
                  href={toExternalHref(url)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-2 p-3 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 transition-colors"
                >
                  <ExternalLink className="w-4 h-4 text-blue-600" />
                  <span className="text-blue-700 text-sm">{url}</span>
                </a>
              ))}
            </div>
          </div>
        )}

        {/* Files */}
        {submission.files && submission.files.length > 0 && (
          <div>
            <h4 className="text-sm text-slate-700 mb-3">File Attachments</h4>
            <SubmissionFileList files={submission.files} />
          </div>
        )}
      </div>

      {/* Extension Requests History */}
      {sortedExtensions.length > 0 && (
        <div className="bg-card rounded-2xl border border-slate-200 p-6 space-y-4">
          <h2 className="text-lg font-semibold text-slate-900 flex items-center gap-2">
            <Calendar className="w-5 h-5 text-brand-500" />
            Extension Requests History
          </h2>
          <div className="divide-y divide-slate-100">
            {sortedExtensions.map((ext: any) => (
              <div key={ext.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 first:pt-0 last:pb-0">
                <div>
                  <p className="text-sm font-medium text-slate-800">
                    Requested {ext.extensionDays} extra days
                  </p>
                  {ext.extensionReason && (
                    <p className="text-xs text-slate-500 mt-0.5">
                      Reason: &ldquo;{ext.extensionReason}&rdquo;
                    </p>
                  )}
                  <p className="text-[11px] text-slate-400 mt-1">
                    Requested on {new Date(ext.submittedAt).toLocaleDateString()}
                  </p>
                </div>
                <div className="self-start sm:self-center">
                  <span className={`px-2.5 py-1 rounded-full text-xs font-semibold ${
                    ext.extensionStatus === 'approved' ? 'bg-emerald-100 text-emerald-800' :
                    ext.extensionStatus === 'rejected' ? 'bg-rose-100 text-rose-800' :
                    'bg-amber-100 text-amber-800'
                  }`}>
                    {ext.extensionStatus === 'approved' ? 'Approved' :
                     ext.extensionStatus === 'rejected' ? 'Rejected' :
                     'Pending Review'}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Review Form */}
      <form onSubmit={handleSubmit} className="bg-card rounded-2xl border border-slate-200 p-6 space-y-6">
        <h3 className="text-lg text-slate-900">{alreadyReviewed ? 'Edit Review' : 'Provide Feedback'}</h3>

        {alreadyReviewed && (
          <div className="p-3 bg-blue-50 border border-blue-200 rounded-lg flex items-start gap-2">
            <AlertCircle className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
            <p className="text-sm text-blue-900">
              You already reviewed this submission. You can correct the feedback, rating
              {decision === 'approve' ? ', and points' : ''}. The decision stays the same.
            </p>
          </div>
        )}

        {/* Rating */}
        <div>
          <label className="block text-sm text-slate-700 mb-2">
            Rating {decision === 'revision'
              ? <span className="text-slate-400 text-xs">(optional)</span>
              : <span className="text-red-500">*</span>}
          </label>
          <div className="flex gap-2">
            {[1, 2, 3, 4, 5].map((star) => (
              <button
                key={star}
                type="button"
                onClick={() => { setRating(star); setRatingError(''); }}
                onMouseEnter={() => setHoveredRating(star)}
                onMouseLeave={() => setHoveredRating(0)}
                className="transition-transform hover:scale-110"
              >
                <Star
                  className={`w-8 h-8 ${
                    star <= (hoveredRating || rating)
                      ? 'fill-yellow-400 text-yellow-400'
                      : 'text-slate-300'
                  }`}
                />
              </button>
            ))}
            <span className="ml-3 text-slate-600 self-center">
              {rating > 0 ? `${rating}/5` : 'Not rated'}
            </span>
          </div>
          {ratingError && (
            <p className="mt-2 text-sm text-red-600 flex items-center gap-1">
              <AlertCircle className="w-4 h-4 shrink-0" />
              {ratingError}
            </p>
          )}
        </div>

        {/* General Feedback */}
        <div>
          <label className="block text-sm text-slate-700 mb-2">
            General Feedback {decision === 'revision'
              ? <span className="text-slate-400 text-xs">(optional, your revision notes below cover the details)</span>
              : <span className="text-red-500">*</span>}
          </label>
          <div className={feedbackError ? 'ring-2 ring-red-400 rounded-lg' : ''}>
            <RichTextEditor
              content={feedbackText}
              onChange={(val) => { setFeedbackText(val); if (val.replace(/<[^>]*>/g, '').trim()) setFeedbackError(''); }}
              placeholder="Provide detailed feedback on the submission..."
              minHeight="200px"
            />
          </div>
          {feedbackError && (
            <p className="mt-2 text-sm text-red-600 flex items-center gap-1">
              <AlertCircle className="w-4 h-4 shrink-0" />
              {feedbackError}
            </p>
          )}
        </div>

        {/* Inline Feedback */}
        <div>
          <div className="flex items-center justify-between mb-3">
            <label className="block text-sm text-slate-700">
              Inline Feedback (Optional)
            </label>
            <button
              type="button"
              onClick={addInlineFeedback}
              className="text-sm text-blue-600 hover:text-blue-700"
            >
              + Add inline comment
            </button>
          </div>
          <div className="space-y-3">
            {inlineFeedback.map((item) => (
              <div key={item.id} className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
                <div className="flex gap-2 mb-2">
                  <select
                    value={item.type}
                    onChange={(e) => updateInlineFeedback(item.id, 'type', e.target.value)}
                    className="px-2 py-1 text-sm border border-slate-300 rounded"
                  >
                    <option value="suggestion">Suggestion</option>
                    <option value="issue">Issue</option>
                    <option value="praise">Praise</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => removeInlineFeedback(item.id)}
                    className="ml-auto text-sm text-slate-600 hover:text-red-600"
                  >
                    Remove
                  </button>
                </div>
                <textarea
                  value={item.comment}
                  onChange={(e) => updateInlineFeedback(item.id, 'comment', e.target.value)}
                  placeholder="Add your comment..."
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded focus:outline-none focus:ring-2 focus:ring-blue-500"
                  rows={2}
                />
              </div>
            ))}
          </div>
        </div>

        {/* Decision */}
        <div>
          <label className="block text-sm text-slate-700 mb-3">
            Decision <span className="text-red-500">*</span>
          </label>
          <div className="grid grid-cols-2 gap-4">
            <button
              type="button"
              disabled={alreadyReviewed}
              onClick={() => { if (alreadyReviewed) return; setDecision('approve'); setDecisionError(''); }}
              className={`p-4 border-2 rounded-xl flex items-center gap-3 transition-all ${
                decision === 'approve'
                  ? 'border-green-500 bg-green-50'
                  : 'border-slate-200 hover:border-green-300'
              } ${alreadyReviewed && decision !== 'approve' ? 'opacity-40 cursor-not-allowed' : ''} ${alreadyReviewed ? 'cursor-default' : ''}`}
            >
              <ThumbsUp className={`w-6 h-6 ${decision === 'approve' ? 'text-green-600' : 'text-slate-400'}`} />
              <div className="text-left">
                <p className="text-slate-900">Approve</p>
                <p className="text-xs text-slate-500">Task completed successfully</p>
              </div>
            </button>
            <button
              type="button"
              disabled={alreadyReviewed}
              onClick={() => { if (alreadyReviewed) return; setDecision('revision'); setDecisionError(''); }}
              className={`p-4 border-2 rounded-xl flex items-center gap-3 transition-all ${
                decision === 'revision'
                  ? 'border-orange-500 bg-orange-50'
                  : 'border-slate-200 hover:border-orange-300'
              } ${alreadyReviewed && decision !== 'revision' ? 'opacity-40 cursor-not-allowed' : ''} ${alreadyReviewed ? 'cursor-default' : ''}`}
            >
              <RotateCw className={`w-6 h-6 ${decision === 'revision' ? 'text-orange-600' : 'text-slate-400'}`} />
              <div className="text-left">
                <p className="text-slate-900">Request Revision</p>
                <p className="text-xs text-slate-500">Needs improvements</p>
              </div>
            </button>
          </div>
          {decisionError && (
            <p className="mt-2 text-sm text-red-600 flex items-center gap-1">
              <AlertCircle className="w-4 h-4 shrink-0" />
              {decisionError}
            </p>
          )}
        </div>

        {/* XP & Coins — mentor confirms or overrides up to the task value. */}
        {decision === 'approve' && (
          <div>
            <label className="block text-sm text-slate-700 mb-2">XP &amp; Coins awarded</label>
            <div className="flex items-center gap-3">
              <input
                type="number"
                min={0}
                max={maxPoints}
                value={pointsAwarded}
                onChange={(e) => {
                  const v = Math.round(Number(e.target.value));
                  setPointsAwarded(Number.isFinite(v) ? Math.max(0, Math.min(maxPoints, v)) : 0);
                  setPointsError('');
                }}
                className="w-24 px-3 py-2 border border-slate-200 rounded-lg text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-brand-500"
                aria-label="XP and Coins awarded"
              />
              <span className="text-sm text-slate-500 tabular-nums">/ {maxPoints}</span>
              {pointsAwarded !== maxPoints && (
                <button
                  type="button"
                  onClick={() => { setPointsAwarded(maxPoints); setPointsError(''); }}
                  className="text-xs font-medium text-brand-600 hover:text-brand-700"
                >
                  Award full
                </button>
              )}
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Task value sets the max. Awarded once as XP (levels) and Coins (gifts).
            </p>
            {pointsError && (
              <p className="mt-2 text-sm text-red-600 flex items-center gap-1">
                <AlertCircle className="w-4 h-4 shrink-0" />
                {pointsError}
              </p>
            )}
          </div>
        )}

        {/* Revision Notes (if revision requested) */}
        {decision === 'revision' && (
          <div>
            <label className="block text-sm text-slate-700 mb-2">
              Revision Notes <span className="text-red-500">*</span>
            </label>
            <textarea
              value={revisionNotes}
              onChange={(e) => { setRevisionNotes(e.target.value); if (e.target.value.trim()) setRevisionError(''); }}
              placeholder="Specify what needs to be improved or corrected..."
              className={`w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 min-h-[100px] ${
                revisionError
                  ? 'border-red-400 focus:ring-red-500'
                  : 'border-slate-200 focus:ring-blue-500'
              }`}
            />
            {revisionError && (
              <p className="mt-2 text-sm text-red-600 flex items-center gap-1">
                <AlertCircle className="w-4 h-4 shrink-0" />
                {revisionError}
              </p>
            )}
          </div>
        )}

        {/* Submit Button */}
        <div className="flex justify-end pt-4 border-t">
          <button
            type="submit"
            disabled={isSubmitting}
            className="px-6 py-2 bg-brand-600 text-white rounded-lg hover:bg-brand-700 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
          >
            {isSubmitting ? (
              <>
                <Spinner size="xs" className="text-white" />
                {alreadyReviewed ? 'Saving...' : 'Submitting...'}
              </>
            ) : (
              <>
                <Send className="w-4 h-4" />
                {alreadyReviewed ? 'Save Changes' : 'Submit Review'}
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
