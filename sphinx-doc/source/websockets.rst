.. _websockets:

WebSockets and ASGI
===================

WebSockets allows CATMAID instances to push data to the client even if the
client didn't request it. This can be useful to inform the client about updates
on the server. An example is the notification about new messages, created e.g.
by cropping a sub-volume out of the image data.

Without WebSockets, the CATMAID web front-end will ask the server for updates
every minute (long polling). Avoiding these requests especially with many
clients lowers the resource requirements of CATMAID. Clients without login
don't do either, because only logged in users get messages.

Long polling is only a fallback: if a WebSockets connection can't be opened or
is lost, the client uses long polling and tries to re-open the connection with
growing delays (from a few seconds to about five minutes). To keep many clients
from sending their requests at the same time, e.g. after a server restart, all
intervals are randomized, failed message checks make the interval grow (to about
15 minutes), and hidden browser tabs don't check for messages until they are
visible again.

Clients send a ping over the WebSockets connection every 25 seconds, which the
server answers. This keeps proxies from closing the connection as idle, and
lets the client notice connections that stopped working. Proxies in front of
the ASGI server therefore need to have an idle timeout longer than 25 seconds,
Nginx's default ``proxy_read_timeout`` of 60 seconds works.

ASGI is the protocol used for this
bi-directional communication and a separate ASGI server (the asynchronous
sibling of WSGI). A common choice for this server is
`Daphne <https://github.com/django/daphne>`_. It is used below for an example
setup.

Note that ``manage.py runserver`` supports ASGI out of the box. This however is
not meant to be used for production setups.

All dependencies for this setup are optional and can be installed with::

  pip install -r django/requirements-async.txt


Setting up an ASGI server
-------------------------

Daphne is already installed as part of CATMAID's dependencies. To run it use the
following command::

    daphne -b 127.0.0.1 -p 8001 mysite.asgi:application

This will start a new Daphne server, listening on port ``8001`` on the localhost
network interface. Additionally, worker instance can be started for support with
a higher websocket connection volume or low latency async tasks. See the example
of the Supervisor/Nginx/Daphne setup in the ``Channels`` documentation
`here <https://channels.readthedocs.io/en/latest/deploying.html#example-setups>`_.

Route ASGI requests to ASGI server
----------------------------------

To make the ASGI server available to the client, the public facing webserver has
to know about it. Of course it would be possible to replace existing *WSGI*
setups altogether and use only Daphne for both ASGI and WSGI. There are many
situations where this is impractical and could cause problems. Therefore we
recommend to only route ASGI requests to the ASGI server and let everything else
be handled by the regular WSGI server.

To make this easier, CATMAID makes all ASGI endpoints available under::

    <CATMAID-URL>/channels/

With this we can tell Nginx (or similar in other webservers) to route all URLs
starting with ``/channels/`` to the ASGI server. This is accomplished by the
following ``location`` block:

.. code-block:: nginx

    location /channels/ {
        proxy_pass http://127.0.0.1:8001/channels/;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";

        proxy_redirect     off;
        proxy_set_header   Host $host;
        proxy_set_header   X-Real-IP $remote_addr;
        proxy_set_header   X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header   X-Forwarded-Host $server_name;
    }

Be sure to use your sub-directory structure as a prefix, if you use any. Also,
if you see errors like "``(104: Connection reset by peer) while reading response
header from upstream``" make sure to increase the available file handles on the
OS level by setting::

    sysctl -w fs.file-max=65536

Make sure to persist this in ``/etc/sysctl.conf``. Additionally, allow Nginx
more fie handles by setting this on the most outer level in
``/etc/nginx.conf``::

    worker_rlimit_nofile 10000;

Use RabbitMQ as back-end
------------------------

The WebSockets layer needs a back-end to share data between different processes.
This happens though a separate database, typically Redis or RabbitMQ. While
``channels_redis`` is available and well supported, we so far only used
``channels_rabbitmq``, because `RabbitMQ
<https://channels.readthedocs.io/en/stable/backends.html#rabbitmq>`_ is also
used in other parts of our infrastructure (e.g. :ref:`Celery <celery>`). If you
install RabbitMQ make sure to install at least version 5.8. With previous
version we experienced connectivity issues. To have a similar setup, install
the ``channels_rabbitmq`` layer package into the virtualenv::

    pip install -U channels_rabbitmq

If you have installed packages from the dependency list
``requirements-async.txt``, the package doesn't need to be installede
separately.

Additionally, the folllowing has to be added to ``settings.py``:

.. code-block:: python

    CHANNEL_LAYERS = {
       "default": {
           "BACKEND": "channels_rabbitmq.core.RabbitmqChannelLayer",
           "CONFIG": {
               "host": "amqp://<user>:<pass>@localhost:5672/asgi"
           },
       },
    }

Adjust the RabbitMQ line above according to your RabbitMQ setup. Details on how
to configue a user, password and vhost (asgi) can be found in the CATMAID
documentation about :ref:`Celery <celery>`.  You can find more information on
this channel layer `here <https://github.com/CJWorkbench/channels_rabbitmq//>`_.

Process management with Supervisord
-----------------------------------

Supervisord is used as an example for a process management configuration in
other parts of this documentation and so we use it here to show how the above
ASGI configuration can be managed alongside the existing Supervisord
configuration. This assumes a Supervisor process group named "catmaid" is
defined in the following file::

    /etc/supervisord/conf.d/catmaid.conf

Add the following lines to this file, between the last ``[program:<name>]``
section and the ``[group:catmaid]`` section:

.. code-block:: ini

    [program:catmaid-daphe]
    directory = /opt/catmaid/django/projects/
    command = /opt/catmaid/django/env/bin/daphne -b 127.0.0.1 -p 8001 --access-log - --proxy-headers mysite.asgi:application
    user = www-data
    stdout_logfile = /opt/catmaid/django/projects/mysite/daphne.log
    redirect_stderr = true

It is also possible to have additional workers help with the work, should there
be many ASGI requests. The details for ``Supervisord``  and ``Nginx`` can be
found in the example setup in the ``Channels`` documentation `here <https://channels.readthedocs.io/en/latest/deploying.html#example-setups>`_.
