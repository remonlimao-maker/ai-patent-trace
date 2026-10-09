export const reviewDestinationRoute=stage=>stage==='next'?'review-next':'review';

export const primaryReviewFilters=(stats={})=>[
  ['todo','待人工审核',stats.todo || 0],
  ['stopped','人工审核未进入下一步',stats.stopped || 0],
  ['history','历史已挖杀成功',stats.history || 0],
  ['all','全部',stats.total || 0]
];
