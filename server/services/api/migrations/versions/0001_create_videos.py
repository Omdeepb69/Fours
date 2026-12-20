"""Create accounts, videos, upload parts, comments and likes.

Revision ID: 0001
Revises:
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0001"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "accounts",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("email", sa.String(320), nullable=False),
        sa.Column("handle", sa.String(40), nullable=False),
        sa.Column("password_hash", sa.String(200), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.PrimaryKeyConstraint("id", name="pk_accounts"),
        sa.UniqueConstraint("email", name="uq_accounts_email"),
        sa.UniqueConstraint("handle", name="uq_accounts_handle"),
        schema="api",
    )
    op.create_table(
        "videos",
        sa.Column("id", sa.String(16), nullable=False),
        sa.Column("owner_id", sa.Integer(), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("description", sa.Text(), nullable=False, server_default=""),
        sa.Column("status", sa.String(16), nullable=False, server_default="uploading"),
        sa.Column("upload_id", sa.String(200), nullable=True),
        sa.Column("size_bytes", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.PrimaryKeyConstraint("id", name="pk_videos"),
        sa.ForeignKeyConstraint(["owner_id"], ["api.accounts.id"], name="fk_videos_owner_id_accounts"),
        schema="api",
    )
    op.create_index("ix_videos_owner_id", "videos", ["owner_id"], schema="api")
    op.create_index("ix_videos_created_at", "videos", ["created_at"], schema="api")
    # Full-text search over titles and descriptions, without a separate search engine.
    op.execute(
        "CREATE INDEX ix_videos_search ON api.videos "
        "USING gin (to_tsvector('english', title || ' ' || description))"
    )
    op.create_table(
        "upload_parts",
        sa.Column("video_id", sa.String(16), nullable=False),
        sa.Column("part_number", sa.Integer(), nullable=False),
        sa.Column("etag", sa.String(100), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("video_id", "part_number", name="pk_upload_parts"),
        sa.ForeignKeyConstraint(
            ["video_id"], ["api.videos.id"], name="fk_upload_parts_video_id_videos", ondelete="CASCADE"
        ),
        schema="api",
    )
    op.create_table(
        "comments",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("video_id", sa.String(16), nullable=False),
        sa.Column("author_id", sa.Integer(), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.PrimaryKeyConstraint("id", name="pk_comments"),
        sa.ForeignKeyConstraint(
            ["video_id"], ["api.videos.id"], name="fk_comments_video_id_videos", ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(["author_id"], ["api.accounts.id"], name="fk_comments_author_id_accounts"),
        schema="api",
    )
    op.create_index("ix_comments_video_id", "comments", ["video_id"], schema="api")
    op.create_table(
        "likes",
        sa.Column("account_id", sa.Integer(), nullable=False),
        sa.Column("video_id", sa.String(16), nullable=False),
        sa.PrimaryKeyConstraint("account_id", "video_id", name="pk_likes"),
        sa.ForeignKeyConstraint(["account_id"], ["api.accounts.id"], name="fk_likes_account_id_accounts"),
        sa.ForeignKeyConstraint(["video_id"], ["api.videos.id"], name="fk_likes_video_id_videos", ondelete="CASCADE"),
        schema="api",
    )


def downgrade() -> None:
    for table in ("likes", "comments", "upload_parts", "videos", "accounts"):
        op.drop_table(table, schema="api")
