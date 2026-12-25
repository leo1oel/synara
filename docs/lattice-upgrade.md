# Upgrading the Lattice pin

Moving Lattice onto a Synara 2.7.0 build of this fork is one-way for an existing data home.
That build applies database migration 158 (Swarm tables) on its first start, even though Swarm is off under the Lattice profile.
A build whose latest migration is 157 or lower refuses to start on that database with "schema too new".

The server takes a backup of the database before it migrates it.
Going back means restoring that backup, so chats written after the upgrade are lost.
