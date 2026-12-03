import json

from django.db import migrations


def reset_migrated_webgl_setting(apps, schema_editor):
    """Remove `prefer_webgl: false` from tile layer settings that were copied
    from user profiles in 2015, when WebGL layers weren't the default yet. These
    settings are still stored as a JSON string, settings changed through the
    client are stored as JSON objects. The client then uses its default (WebGL)
    again, unless users switch WebGL off themselves.
    """
    ClientData = apps.get_model('catmaid', 'ClientData')

    tile_layer_settings = ClientData.objects.filter(datastore__name='settings',
            key='tile-layer')
    for setting in tile_layer_settings:
        if not isinstance(setting.value, str):
            continue
        value = json.loads(setting.value)
        entries = value.get('entries', {})
        if entries.get('prefer_webgl', {}).get('value') is False:
            del entries['prefer_webgl']
            setting.value = json.dumps(value, separators=(',', ':'))
            setting.save()


class Migration(migrations.Migration):

    dependencies = [
        ('catmaid', '0125_ensure_models_use_correct_auto_id_field'),
    ]

    operations = [
        migrations.RunPython(reset_migrated_webgl_setting, migrations.RunPython.noop),
    ]
