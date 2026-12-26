# Child worktrees

## Parent worktree

The worktree that created a child. The branch it had checked out at creation
remains the target for that child's roll-ups.

## Child worktree

An independent project space and checkout for one part of the parent's feature.

## Update from parent

Apply the parent branch's latest committed changes to the child. The parent
stays unchanged.

## Roll up to parent

Update and verify one child, then advance the recorded parent branch to include
the child's individual commits. The child stays available for further work.
