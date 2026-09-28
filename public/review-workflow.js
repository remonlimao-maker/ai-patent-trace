export const REVIEW_WORKFLOW_STAGES=Object.freeze(['todo','next','stopped']);

const NEXT_STEP_CONCLUSIONS=new Set(['continue_investigation','potential_infringement','infringement_opinion']);

export function reviewWorkflowStage(review={}){
  if(review?.status!=='closed')return 'todo';
  return NEXT_STEP_CONCLUSIONS.has(review?.conclusion)?'next':'stopped';
}
