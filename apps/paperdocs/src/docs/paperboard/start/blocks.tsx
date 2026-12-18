import {
    PaperCode,
    PaperFlex,
    PaperLink,
    PaperText,
    PaperTextList,
} from "@mileniumhq/paperui";

export default function BlocksDoc() {
    return (
        <PaperFlex direction="column" gap="double" fullWidth>
            <PaperText preset="header" as="h1">Automate with Blocks</PaperText>
            <PaperText preset="body" as="p">
                Blocks builds automations by snapping blocks together.
                A flow starts on an event, such as a player joining your server or the agent texting you, and runs the steps under it.
                Every panel you add brings its own blocks, so one flow can reach across your panels.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="before-you-start">Before you start</PaperText>
            <PaperText preset="body" as="p">
                Add Blocks from the Panel Library, and the panels the flows use.
                Every one of your computers gets them. A flow runs on its project's computer, and uses the panels there, and the steps and values of your other computers' panels.
                See <PaperLink href="/docs/paperboard/panels/">Add and manage panels</PaperLink>.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="projects">Projects</PaperText>
            <PaperText preset="body" as="p">
                Blocks opens on your projects. A project is one canvas of flows.
                Select <b>New project</b> to start one, or select a project to open it.
                With several computers, New project also asks which one the project runs on, and the project's card and editor show it.
                It asks what to start with: an empty project, or a template that is ready to run.
                Blocks has <b>Count runs with Data</b>, and other panels add their own while they run, such as Game Server's <b>Restart a game server every night</b> and <b>Log when a backup fails</b>.
                A template that can't be made yet is greyed out and says why, such as <b>Make a server in Game Server first</b>.
                A project's <b>⋮</b> menu has <b>Open</b>, <b>Rename</b>, <b>Make a copy</b> and <b>Delete</b>.
            </PaperText>
            <PaperText preset="body" as="p">
                The switch on each project turns its flows on and off.
                When it is off, the project's flows don't start on their events. <b>Run</b> still works.
                Blocks saves your changes as you make them.
            </PaperText>
            <PaperText preset="body" as="p">
                Flows can manage projects too. The <b>Projects</b> section of the Library can create, rename, copy, delete, turn on, run and stop them, and start a flow when another one fails.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="build-a-flow">Build a flow</PaperText>
            <PaperTextList ordered>
                <li>Open a project. The Library is on the left, and the canvas is on the right.</li>
                <li>Pick a section in the Library's rail to open its blocks (pick it again to close them), or type in the search box above the blocks to search every section.</li>
                <li>Drag a block that starts a flow onto the canvas, such as <b>When Run is clicked</b> in <b>Flow</b>.</li>
                <li>Drag steps into its gap. Each step snaps under the one before it.</li>
                <li>Drop values into the rounded and pointed holes in a block. A rounded hole takes a value, and a pointed one takes true or false.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                A hole for a thing a panel has, such as a server, a bot or a conversation, starts as a menu of the ones there are. Pick one, or drop a block over the menu, such as a variable, to use a value from the flow instead. Every other menu in a hole works the same way.
            </PaperText>
            <PaperText preset="body" as="p">
                A step that gives something back, such as <b>Send Message</b>, has a gear. Select it to see what the step gave back, such as the message and its ID, and drag those blocks into later steps.
                Each one reads what its own step gave the last time it ran.
                A <b>When</b> block that comes with something, such as <b>When a Panel Is Removed</b>, has a gear too, with what it came with: the panel's ID and name.
            </PaperText>
            <PaperText preset="body" as="p">
                To delete a block, drag it onto the trash in the corner of the canvas.
                The buttons above the trash zoom in, zoom out and reset the view.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="library">What the Library has</PaperText>
            <PaperText preset="body" as="p">
                The first sections are Blocks' own: <b>Flow</b> (waits, conditions, loops and <b>Try</b>), <b>Logic</b>, <b>Math</b>, <b>Text</b>, <b>Lists</b>, <b>Data</b>, <b>Time</b> (with the schedules), <b>Web</b>, <b>Variables</b> and <b>Functions</b>.
                Under them, each installed panel has a section with its icon. Its blocks show the same icon and share a colour.
                A panel with projects of its own, such as Game Server's servers, has a menu at the top of its section to pick which one the blocks use. Each project shows the picture its panel shows, such as a server's icon. A search finds the blocks of the project picked there.
            </PaperText>
            <PaperText preset="body" as="p">
                <PaperLink href="/docs/paperboard/builder/">Builder</PaperLink> adds these blocks for your pages.
            </PaperText>
            <PaperTextList>
                <li><b>When … button … is pressed</b> starts a flow. Pick the page and the button's event name.</li>
                <li><b>Set page value</b> changes a named value on a page. <b>Page value</b> reads it and <b>Clear page value</b> leaves it unset.</li>
                <li><b>List pages</b> gives you every page of every site in Builder.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                Paperboard's own sections are at the bottom, on every computer:
            </PaperText>
            <PaperTextList>
                <li><b>System</b> reads the computer: <b>This Computer</b>, <b>All Computers</b> (this one and the ones paired with it), <b>Operating System</b>, <b>Paperboard Version</b>, <b>System Usage</b> (processor, memory and disk) and <b>Panel Problems</b> (what went wrong in its panels). To read them on another computer, pick it in the menu at the top of the Library.</li>
                <li><b>Panels</b> reads and changes the panels: <b>Installed Panels</b>, <b>Panels With Updates</b> and <b>Store Panels</b>, the steps <b>Add Panel</b>, <b>Update Panel</b>, <b>Remove Panel</b>, <b>Enable Panel</b>, <b>Disable Panel</b> and <b>Restart Panel</b>, and the events <b>When a Panel Is Added</b>, <b>When a Panel Is Removed</b> and <b>When a Panel Updates</b>. Adding, updating and removing a panel does it on every paired computer, as the store does. Like Paperboard's updates, <b>Update Panel</b> doesn't update a panel while something important it runs is going. Removing a panel keeps its settings and files.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                With several computers, the menu at the top of the Library picks whose panels it shows: the project's computer at first, or another one.
                Another computer's section has its panels' steps and values, such as making a backup of a server there. Its events, and <b>When … changes</b>, aren't in it: a flow starts on its own computer's.
                Its blocks show that computer's icon after the panel's, and say its name when you point at them. They run on that computer, and fail with a warning when it can't be reached or doesn't have the panel.
            </PaperText>
            <PaperText preset="body" as="p">
                For tidy output, <b>Text</b> has <b>pad</b> (7 becomes 007) and <b>with … decimals</b> (1234.5 becomes 1,234.50), and <b>Flow</b> has <b>For each … at …</b>, which gives each item and its position.
            </PaperText>
            <PaperText preset="body" as="p">
                A block whose panel is not running stays on the canvas with a warning, and works again when the panel is back.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="run">Run and stop flows</PaperText>
            <PaperText preset="body" as="p">
                Select <b>Run</b> (▶) at the top right to run the flows that start with <b>When Run is clicked</b>.
                A project without one runs its schedules' flows once instead, so you can try them without waiting.
                Flows that start on an event run on their own whenever it happens.
                While flows are running, <b>Stop</b> stops them.
            </PaperText>
            <PaperText preset="body" as="p">
                The <b>Console</b> under the canvas shows what <b>Log</b> blocks write, and every error. It keeps each project's last 200 lines.
                A block that fails also gets a warning on the canvas that says what went wrong.
                To handle a failure inside a flow, put the steps in a <b>Try</b> block: the steps under <b>If it fails</b> run instead of the flow stopping, and <b>error message</b> holds the reason.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="schedules">Run on a schedule</PaperText>
            <PaperText preset="body" as="p">
                The first blocks in <b>Time</b> start a flow on a schedule instead of an event:
            </PaperText>
            <PaperTextList>
                <li><b>Every 5 minutes</b> runs again and again, that long apart. Pick seconds, minutes or hours; the shortest is 5 seconds.</li>
                <li><b>Every day at 00:00</b> runs once a day at that time.</li>
                <li><b>On weekdays at 00:00</b> runs on weekdays, weekends, or one day of the week.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                Type a time as hours and minutes on a 24-hour clock, such as <PaperCode>04:00</PaperCode> or <PaperCode>23:30</PaperCode>. Times are on the clock of the computer the flows run on.
                The night the clocks go forward, a time they skip runs an hour later; the night they go back, a time that comes twice runs once.
            </PaperText>
            <PaperText preset="body" as="p">
                Schedules run while the project's switch is on, with Blocks open or closed. Under each one, a line says when it runs next.
                If a run is still going when the next one is due, that one is skipped, and the Console says so.
                A run missed while the computer was off or asleep runs once when Blocks is back, a minute after it starts, and the schedule goes on from there. It never runs once for every run it missed, and a restart never runs it twice.
                Switching a project off, or changing a schedule, starts the schedule again from then.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="data">Keep data between runs</PaperText>
            <PaperText preset="body" as="p">
                A variable starts empty each run. To keep a value for the next run, use <b>Data</b>: each project keeps its own values by key, through restarts, until a flow deletes them.
            </PaperText>
            <PaperTextList>
                <li><b>Save data</b> keeps a value under a key: text, a number, true or false, a list or an object.</li>
                <li><b>data … or …</b> reads the value under a key, or the second value when there is none.</li>
                <li><b>Change data … by …</b> adds to a number, starting from 0. Flows that count at the same time never lose a count.</li>
                <li><b>data … exists</b>, <b>Delete data</b> and <b>data keys</b> check, remove and list what is kept.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                A project keeps up to 1000 keys and 512 KB of data. Data is in Blocks' backups, and loading a backup brings back its data.
                Deleting a project deletes its data; <b>Make a copy</b> starts with none.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="secrets">Keys, tokens and passwords</PaperText>
            <PaperText preset="body" as="p">
                Put a key, a token or a password in a <b>Secret</b> block, in <b>Text</b>. Select it to type the secret; select it again to replace or clear it.
                It shows as <PaperCode>•••••</PaperCode> everywhere: on the canvas, in the log and in errors. It goes into any hole that takes text.
            </PaperText>
            <PaperText preset="body" as="p">
                A secret stays on the computer it was typed on. An exported project, a backup or another computer has the block but not the secret, so set it again there.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="variables">Variables</PaperText>
            <PaperText preset="body" as="p">
                In <b>Variables</b>, select <b>Create variable</b> and name it.
                The section then has blocks to set the variable, change it by a number, and read it.
                Each run starts with its variables empty. Reading a variable that has no value yet is an error.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="functions">Functions</PaperText>
            <PaperText preset="body" as="p">
                A function is a set of steps you make once and use from any flow in the project.
            </PaperText>
            <PaperTextList ordered>
                <li>In <b>Functions</b>, drag <b>to do something</b> onto the canvas and type its name over <b>do something</b>.</li>
                <li>Put its steps inside it. Select the gear on the block to give it inputs.</li>
                <li>A block that calls it now appears in <b>Functions</b>. Drag it into a flow.</li>
            </PaperTextList>
            <PaperText preset="body" as="p">
                The second block, the one with <b>return</b>, makes a function that gives back a value. Its call block goes into a hole like any other value.
                The <b>if</b> block with <b>return</b> in it ends a function early when its condition is true.
                A function that calls itself more than 1000 times deep fails with <PaperCode>Functions called each other 1000 deep, so the run stopped</PaperCode>.
            </PaperText>

            <PaperText preset="subheader" as="h2" id="files-and-backups">Files and backups</PaperText>
            <PaperText preset="body" as="p">
                The menus under the project's name hold the rest:
            </PaperText>
            <PaperTextList>
                <li><b>Project</b>: <b>New project</b>, <b>Make a copy</b>, <b>Rename</b> and <b>Delete</b>.</li>
                <li><b>File</b>: <b>Export</b> saves the project's flows to a file. <b>Import</b> adds a file's flows to this canvas, next to the ones already on it.</li>
                <li><b>Backup</b>: <b>Create backup</b> backs up every project and its data. The first time, Blocks asks where backups go. <b>Load backup</b> replaces every project and its data with a backup's, and stops the flows running now. Schedules don't run again for times they already ran.</li>
            </PaperTextList>

            <PaperText preset="body" as="p">
                Next: <PaperLink href="/docs/paperboard/server-daemon/">run panels on another computer</PaperLink>.
            </PaperText>
        </PaperFlex>
    );
}
