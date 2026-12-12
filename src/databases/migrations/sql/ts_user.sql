USE syscloud_vn;

SET ANSI_NULLS ON;


GO
SET QUOTED_IDENTIFIER ON;


GO
CREATE TABLE [dbo].[ts_user] (
	[keyid]						INT				IDENTITY (1, 1) NOT NULL,
	[isactive]					CHAR (1)			NOT NULL,
	[created]					DATETIME			NOT NULL,
	[user_code_created]		NVARCHAR (20)	NULL,
	[user_name_created]		NVARCHAR (50)	NULL,
	[updated]					DATETIME			NULL,
	[user_code_updated]		NVARCHAR (20)	NULL,
	[user_name_updated]		NVARCHAR (50)	NULL,
	[user_code]					NVARCHAR (20)	NOT NULL,
	[employee_code]			NVARCHAR (20)	NOT NULL,
	[user_password]			NVARCHAR (20)	NOT NULL,
	[user_password_updated]	DATETIME			NULL,
	[managment_grade]			NVARCHAR (20)	NULL,
	[analytical_grade]		NVARCHAR (20)	NULL,
	[inspect_grade]			NVARCHAR (20)	NULL,
	[approval_grade]			NVARCHAR (20)	NULL,
	[query_grade]				NVARCHAR (20)	NULL,
	[accumulative_grade]		NVARCHAR (20)	NULL,
	[isadmin]					BIT				NULL,
	[remark]						NTEXT				NULL,
	[remember_token]			VARCHAR (255)	NULL,
	[current_factory_code]	VARCHAR (100)	NULL,
	[current_dept_code]		VARCHAR (100)	NULL,
	[timezone]					VARCHAR (100)	NULL,
	[locale]						VARCHAR (100)	NULL,
	[role]						NVARCHAR (20)	NULL,
	[is_redỉrect]				TINYINT			NULL,
	[is_redirect]				TINYINT			NULL
) ON [PRIMARY] TEXTIMAGE_ON [PRIMARY];


GO
ALTER TABLE [dbo].[ts_user]
	ADD DEFAULT ((0)) FOR [is_redỉrect];


GO
ALTER TABLE [dbo].[ts_user]
	ADD DEFAULT ((0)) FOR [is_redirect];