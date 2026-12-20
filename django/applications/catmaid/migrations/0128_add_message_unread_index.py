from django.db import migrations, models


forward = """
    CREATE INDEX message_unread_user_time_idx ON message (user_id, time DESC)
        WHERE NOT read;
"""


backward = """
    DROP INDEX message_unread_user_time_idx;
"""


class Migration(migrations.Migration):
    """Clients without WebSockets connection ask regularly for the latest unread
    message of their user. A partial index on unread messages keeps this cheap
    with many users and messages.
    """

    dependencies = [
        ('catmaid', '0127_add_writable_stack_sharing'),
    ]

    operations = [
        migrations.RunSQL(forward, backward, [
            migrations.AddIndex(
                model_name='message',
                index=models.Index(condition=models.Q(('read', False)),
                        fields=['user', '-time'], name='message_unread_user_time_idx'),
            ),
        ]),
    ]
